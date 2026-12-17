import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import multipart from '@fastify/multipart';
import { eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { AesGcmService } from '../src/common/security/aes-gcm.service';
import { users } from '../src/common/db/schema/auth';
import { kbChunks, kbDocuments } from '../src/common/db/schema/agent';
import { MODEL_HTTP, type ModelHttp } from '../src/modules/agent/model.types';
import {
  KB_OCR_RUNNER,
  type KbOcrRunner,
  type OcrImageResult,
  type OcrPdfPageResult,
} from '../src/modules/kb/kb.ocr';
import { KbService } from '../src/modules/kb/kb.service';
import type { AuthContext } from '../src/modules/auth/auth.types';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

interface InjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  json: <T = unknown>() => T;
  body: string;
}

class FakeModelHttp implements ModelHttp {
  chatContent = '根据知识库资料整理，请以原文为准 [1]。';
  requests: Array<{ url: string; body: string }> = [];

  async request(input: {
    url: string;
    headers: Record<string, string>;
    body: string;
  }): Promise<{ status: number; text: string }> {
    this.requests.push({ url: input.url, body: input.body });
    if (input.url.includes('/chat/completions')) {
      return {
        status: 200,
        text: JSON.stringify({
          model: 'fake-chat',
          choices: [{ message: { content: this.chatContent } }],
          usage: { prompt_tokens: 10, completion_tokens: 12 },
        }),
      };
    }
    const body = JSON.parse(input.body) as { input: string[] };
    return {
      status: 200,
      text: JSON.stringify({
        model: 'fake-embed',
        data: body.input.map(() => ({
          embedding: Array.from({ length: 1_024 }, (_, index) => (index === 0 ? 1 : 0)),
        })),
        usage: { prompt_tokens: body.input.length },
      }),
    };
  }
}

class FakeOcrRunner implements KbOcrRunner {
  mode: 'ok' | 'tool_missing' = 'ok';
  text = 'OCR 默认识别文本';
  calls = 0;

  async ocrImage(_buffer: Buffer, _options?: { timeoutMs?: number }): Promise<OcrImageResult> {
    this.calls += 1;
    if (this.mode === 'tool_missing') return { text: '', skipped: 'tool_missing' };
    return { text: this.text };
  }

  async ocrPdfPages(
    _buffer: Buffer,
    pages: number[],
    _options?: { timeoutMs?: number },
  ): Promise<OcrPdfPageResult[]> {
    return pages.map((page) => ({ page, text: '', skipped: 'tool_missing' as const }));
  }
}

function setCookies(response: InjectResponse): string[] {
  const raw = response.headers['set-cookie'];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function cookieHeader(response: InjectResponse): string {
  return setCookies(response)
    .map((cookie) => cookie.split(';')[0])
    .filter(Boolean)
    .join('; ');
}

function cookieValue(response: InjectResponse, name: string): string | undefined {
  const cookie = setCookies(response).find((item) => item.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1).split(';')[0] ?? '') : undefined;
}

function multipartBody(
  filename: string,
  content: Buffer,
  contentType = 'text/markdown',
): { boundary: string; body: Buffer } {
  const boundary = `----atlas-${randomUUID()}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return { boundary, body: Buffer.concat([head, content, tail]) };
}

interface DocumentRow {
  parseStatus: string;
  ocrStatus: string;
  chunkCount: number;
  metadataJson: Record<string, unknown> | null;
}

describeWithDatabase('WP-30 多模态知识库 OCR、检索增强与 RAG 评测闭环', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let fakeModel: FakeModelHttp;
  let fakeOcr: FakeOcrRunner;
  let adminCookie = '';
  let adminCsrf = '';
  let tenantId = '';
  let adminId = '';
  let kbService: KbService;

  async function inject(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    options: {
      payload?: unknown;
      cookie?: string;
      csrf?: string;
      headers?: Record<string, string>;
    } = {},
  ): Promise<InjectResponse> {
    const headers: Record<string, string> = { ...options.headers };
    if (options.cookie) headers.cookie = options.cookie;
    if (options.csrf && !['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = options.csrf;
    return (await app.inject({
      method,
      url,
      headers,
      payload: options.payload as object | undefined,
    })) as unknown as InjectResponse;
  }

  function data<T>(response: InjectResponse): T {
    return response.json<{ data: T }>().data;
  }

  async function uploadMarkdown(input: {
    filename: string;
    title: string;
    category: string;
    content: string;
  }): Promise<string> {
    const upload = multipartBody(input.filename, Buffer.from(input.content, 'utf8'));
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/kb/documents?category=${encodeURIComponent(input.category)}&title=${encodeURIComponent(input.title)}`,
      headers: {
        cookie: adminCookie,
        'x-csrf-token': adminCsrf,
        'content-type': `multipart/form-data; boundary=${upload.boundary}`,
      },
      payload: upload.body,
    });
    expect(response.statusCode).toBe(201);
    return (response.json() as { data: { id: string } }).data.id;
  }

  async function readDocument(id: string): Promise<DocumentRow | undefined> {
    const rows = await database
      .select({
        parseStatus: kbDocuments.parseStatus,
        ocrStatus: kbDocuments.ocrStatus,
        chunkCount: kbDocuments.chunkCount,
        metadataJson: kbDocuments.metadataJson,
      })
      .from(kbDocuments)
      .where(eq(kbDocuments.id, id))
      .limit(1);
    return rows[0];
  }

  async function waitDocument(
    id: string,
    predicate: (row: DocumentRow) => boolean,
    label: string,
  ): Promise<DocumentRow> {
    let row: DocumentRow | undefined;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      row = await readDocument(id);
      if (row && predicate(row)) return row;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`等待文档状态超时：${label}，当前=${JSON.stringify(row)}`);
  }

  async function insertDocument(input: { title: string; content: string }): Promise<string> {
    const rows = await database
      .insert(kbDocuments)
      .values({
        tenantId,
        title: input.title,
        fileId: randomUUID(),
        category: 'public',
        checksum: randomUUID().replaceAll('-', ''),
        chunkCount: 1,
        parseStatus: 'ready',
        ocrStatus: 'none',
        status: 'active',
        uploadedBy: adminId,
      })
      .returning({ id: kbDocuments.id });
    const docId = rows[0]?.id;
    if (!docId) throw new Error('测试文档插入失败');
    await database.insert(kbChunks).values({
      tenantId,
      docId,
      seq: 0,
      sectionTitle: '正文',
      content: input.content,
      kind: 'text',
      metadataJson: {},
    });
    await database.execute(
      sql`update kb_chunks set tsv = to_tsvector('simple', content) where doc_id = ${docId}`,
    );
    return docId;
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    database = createDatabase(databaseUrl as string).db;
    await database.execute(sql`truncate table tenants cascade`);
    fakeModel = new FakeModelHttp();
    fakeOcr = new FakeOcrRunner();

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AesGcmService)
      .useValue(new AesGcmService('wp30-test-master-key-0123456789'))
      .overrideProvider(MODEL_HTTP)
      .useValue(fakeModel)
      .overrideProvider(KB_OCR_RUNNER)
      .useValue(fakeOcr)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 10 } });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    kbService = app.get(KbService);

    const bootstrap = await inject('POST', '/api/v1/system/bootstrap', {
      payload: {
        companyName: 'WP-30 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: 'Atlas12345',
      },
    });
    expect(bootstrap.statusCode).toBe(200);
    const login = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas12345' },
    });
    expect(login.statusCode).toBe(200);
    adminCookie = cookieHeader(login);
    adminCsrf = cookieValue(login, 'atlas_csrf') ?? '';

    const userRows = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'admin'))
      .limit(1);
    adminId = userRows[0]?.id ?? '';
    tenantId = userRows[0]?.tenantId ?? '';

    const saveModel = await inject('PUT', '/api/v1/system/settings/model', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        baseUrl: 'https://fake.test/v1',
        chatModel: 'fake-chat',
        embeddingModel: 'fake-embed',
        embeddingDim: 1024,
        timeoutMs: 5_000,
        maxRetries: 1,
        apiKey: 'sk-wp30-secret',
      },
    });
    expect(saveModel.statusCode).toBe(200);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('KB-ENH-T01：带截图 Markdown 主正文先 ready，OCR 独立异步回填；OCR 缺失只跳过不标失败', async () => {
    fakeOcr.mode = 'ok';
    fakeOcr.text = 'OCR 回填：架构流程图包含采集、清洗、向量化三个节点';
    const docId = await uploadMarkdown({
      filename: '流程手册.md',
      title: '流程手册（含架构图）',
      category: 'public',
      content: `# 流程手册\n\n数据平台流程说明正文，包含采集与清洗步骤。\n\n![架构图](${PNG_1X1})\n`,
    });
    const done = await waitDocument(
      docId,
      (row) => row.parseStatus === 'ready' && row.ocrStatus === 'done',
      'OCR 回填完成',
    );
    expect(done.chunkCount).toBeGreaterThanOrEqual(1);
    expect(done.metadataJson).toMatchObject({ imageCount: 1, ocrDoneCount: 1 });

    const chunks = await database
      .select({
        kind: kbChunks.kind,
        content: kbChunks.content,
        metadataJson: kbChunks.metadataJson,
      })
      .from(kbChunks)
      .where(eq(kbChunks.docId, docId));
    const mainChunks = chunks.filter((chunk) => chunk.kind === 'text');
    const imageChunks = chunks.filter((chunk) => chunk.kind === 'image');
    expect(mainChunks.length).toBeGreaterThanOrEqual(1);
    expect(imageChunks).toHaveLength(1);
    expect(mainChunks.map((chunk) => chunk.content).join('\n')).not.toContain('data:image');
    expect(mainChunks.map((chunk) => chunk.content).join('\n')).not.toContain('OCR 回填');
    expect(imageChunks[0]?.content).toBe('架构图');
    expect(imageChunks[0]?.metadataJson).toMatchObject({
      kind: 'image',
      ocr_status: 'done',
      ocr_policy: 'auto',
      ocr_text: fakeOcr.text,
    });
    expect(String(imageChunks[0]?.metadataJson?.image_url ?? '')).toMatch(
      /^\/api\/v1\/files\/[0-9a-f-]{36}$/,
    );

    fakeOcr.mode = 'tool_missing';
    const skippedId = await uploadMarkdown({
      filename: '截图说明.md',
      title: '截图说明（OCR 缺失降级）',
      category: 'public',
      content: `# 截图说明\n\n未安装 OCR 工具时主正文仍正常入库。\n\n![系统截图](${PNG_1X1})\n`,
    });
    const skipped = await waitDocument(
      skippedId,
      (row) => row.parseStatus === 'ready' && row.ocrStatus === 'skipped',
      'OCR 跳过且文档不失败',
    );
    expect(skipped.chunkCount).toBeGreaterThanOrEqual(1);
    expect(skipped.parseStatus).toBe('ready');
    expect(skipped.metadataJson).toMatchObject({ ocrDoneCount: 0, ocrSkippedCount: 1 });
    fakeOcr.mode = 'ok';
  });

  it('KB-ENH-T02：auto 策略截图 OCR 仅存 metadata 并折减分数；公开访客回复带图片 URL', async () => {
    const defaultSettings = await inject('GET', '/api/v1/kb/retrieval-settings', {
      cookie: adminCookie,
    });
    expect(defaultSettings.statusCode).toBe(200);
    expect(data<Record<string, unknown>>(defaultSettings)).toMatchObject({
      ocrPolicy: 'auto',
      screenshotScoreFactor: 0.5,
      queryRewriteEnabled: false,
      rerankEnabled: false,
      visionEnabled: false,
    });

    const updated = await inject('PUT', '/api/v1/kb/retrieval-settings', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { ocrPolicy: 'auto', screenshotScoreFactor: 0.4 },
    });
    expect(updated.statusCode).toBe(200);
    expect(data<{ screenshotScoreFactor: number }>(updated).screenshotScoreFactor).toBe(0.4);

    fakeOcr.text = '演示登记：坪效 98765 元，演示数据请勿用于正式经营分析';
    const docId = await uploadMarkdown({
      filename: '演示看板.md',
      title: '经营看板演示说明',
      category: 'public',
      content: `# 经营看板演示说明\n\n本段正文只说明看板截图用于演示流程。\n\n![系统截图](${PNG_1X1})\n`,
    });
    await waitDocument(
      docId,
      (row) => row.parseStatus === 'ready' && row.ocrStatus === 'done',
      '演示截图 OCR 完成',
    );

    const auth = {
      tenant: { id: tenantId },
      user: { id: adminId },
      currentUser: { id: adminId, isConfigAdmin: true, permissions: ['*'] },
      via: 'web',
      session: { ip: '127.0.0.1' },
    } as unknown as AuthContext;
    const retrieval = await kbService.retrieve(auth, '演示坪效 98765');
    const screenshotHit = retrieval.hits.find(
      (hit) => hit.docId === docId && hit.kind === 'image',
    );
    expect(screenshotHit).toBeTruthy();
    expect(screenshotHit?.ocrText).toContain('98765');
    expect(screenshotHit?.content).not.toContain('98765');
    expect(screenshotHit?.isScreenshot).toBe(true);
    expect(screenshotHit?.scoreFactor).toBe(0.4);

    fakeOcr.text = '扫码查看门店地址与营业时间';
    const publicDocId = await uploadMarkdown({
      filename: '门店二维码.md',
      title: '门店二维码入口',
      category: 'public_external',
      content: `# 门店二维码入口\n\n到店可扫描二维码查看电子地图。\n\n![门店二维码说明](${PNG_1X1})\n`,
    });
    await waitDocument(
      publicDocId,
      (row) => row.parseStatus === 'ready' && row.ocrStatus === 'done',
      '二维码图 OCR 完成',
    );

    const saveConfig = await inject('PUT', '/api/v1/agent/guest-support/config', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        enabled: true,
        title: '门店在线客服',
        welcome: '您好，这里是门店在线客服。',
        rateLimitRpm: 20,
        blockedWords: [],
      },
    });
    expect(saveConfig.statusCode).toBe(200);
    const shareKey = data<{ shareKey: string }>(saveConfig).shareKey;

    fakeModel.chatContent = '请查看门店二维码图片：[1]。';
    const ask = await inject('POST', `/api/v1/public/guest-support/${shareKey}/ask`, {
      payload: { question: '门店二维码在哪里查看？', visitorId: 'wp30-visitor' },
      headers: { 'x-forwarded-for': '203.0.113.30' },
    });
    expect(ask.statusCode).toBe(201);
    const answer = data<{
      hitCount: number;
      images: Array<{ url: string; docId: string; title: string; alt?: string }>;
      citations: Array<{ docId: string; imageUrl?: string }>;
    }>(ask);
    expect(answer.hitCount).toBeGreaterThan(0);
    const image = answer.images.find((item) => item.docId === publicDocId);
    expect(image).toBeTruthy();
    expect(image?.url).toMatch(/^\/api\/v1\/files\/[0-9a-f-]{36}$/);
    expect(image?.alt).toBe('门店二维码说明');
    expect(answer.citations.some((citation) => citation.docId === publicDocId && citation.imageUrl === image?.url)).toBe(true);
  });

  it('KB-ENH-T03：创建 10 条评测用例批量执行两次，产出指标、失败明细与历史对比', async () => {
    const resetSettings = await inject('PUT', '/api/v1/kb/retrieval-settings', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        ocrPolicy: 'auto',
        screenshotScoreFactor: 0.5,
        queryRewriteEnabled: false,
        rerankEnabled: false,
        visionEnabled: false,
      },
    });
    expect(resetSettings.statusCode).toBe(200);

    const travelDocId = await insertDocument({
      title: '差旅报销管理制度',
      content: '差旅报销标准：高铁二等座实报实销，住宿费每晚 500 元，出差补助每天 120 元，返程后 15 个工作日内提交报销。',
    });
    const purchaseDocId = await insertDocument({
      title: '采购审批制度',
      content: '采购金额超过 50000 元需要总经理审批，采购合同必须附三家比价记录。',
    });
    const leaveDocId = await insertDocument({
      title: '年假与调休制度',
      content: '员工入职满一年享有 5 天年假，满十年享有 10 天年假；节假日值班可申请调休，调休需在三个月内使用。',
    });

    const cases: Array<{
      question: string;
      expectedDocIds?: string[];
      expectedKeywords?: string[];
    }> = [
      { question: '差旅报销标准 高铁二等座', expectedDocIds: [travelDocId], expectedKeywords: ['二等座'] },
      { question: '住宿费每晚 500 元', expectedDocIds: [travelDocId], expectedKeywords: ['住宿费'] },
      { question: '出差补助每天多少钱', expectedDocIds: [travelDocId], expectedKeywords: ['120'] },
      { question: '报销提交时限是多少工作日', expectedDocIds: [travelDocId], expectedKeywords: ['15'] },
      { question: '采购金额超过多少需要总经理审批', expectedDocIds: [purchaseDocId], expectedKeywords: ['50000'] },
      { question: '采购合同比价记录要求', expectedDocIds: [purchaseDocId], expectedKeywords: ['三家'] },
      { question: '员工年假有几天', expectedDocIds: [leaveDocId], expectedKeywords: ['年假'] },
      { question: '节假日值班调休有效期', expectedDocIds: [leaveDocId], expectedKeywords: ['调休'] },
      { question: '入职满十年年假天数', expectedDocIds: [leaveDocId], expectedKeywords: ['十年'] },
      {
        question: '量子引力咖啡机保修政策 zzzqwerty',
        expectedDocIds: [],
        expectedKeywords: ['绝不存在的关键词zzzz'],
      },
    ];

    for (const item of cases) {
      const created = await inject('POST', '/api/v1/kb/eval/cases', {
        cookie: adminCookie,
        csrf: adminCsrf,
        payload: { ...item, topK: 6 },
      });
      expect(created.statusCode).toBe(201);
    }
    const listCases = await inject('GET', '/api/v1/kb/eval/cases?page=1&pageSize=50', {
      cookie: adminCookie,
    });
    expect(listCases.statusCode).toBe(200);
    expect(data<{ total: number; items: unknown[] }>(listCases).total).toBe(10);

    const firstRunResponse = await inject('POST', '/api/v1/kb/eval/runs', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {},
    });
    expect(firstRunResponse.statusCode).toBe(201);
    const firstRun = data<{
      id: string;
      status: string;
      totalCases: number;
      hitCount: number;
      hitRate: number;
      recallAtK: number;
      citationComplianceRate: number;
      avgLatencyMs: number;
      report: {
        metrics: {
          hitRate: number;
          recallAtK: number;
          citationComplianceRate: number;
          avgLatencyMs: number;
        };
        cases: Array<{
          question: string;
          hit: boolean;
          recallAtK: number;
          citationCompliant: boolean;
          error?: string;
        }>;
      };
      comparison: {
        previousRunId: string | null;
        previous: unknown;
        delta: unknown;
      };
    }>(firstRunResponse);
    expect(firstRun.totalCases).toBe(10);
    expect(firstRun.status).toBe('succeeded');
    expect(firstRun.hitRate).toBe(0.9);
    expect(firstRun.hitCount).toBe(9);
    expect(firstRun.recallAtK).toBe(0.9);
    expect(firstRun.citationComplianceRate).toBe(1);
    expect(firstRun.report.cases).toHaveLength(10);
    expect(firstRun.report.metrics.hitRate).toBe(0.9);
    expect(firstRun.comparison.previousRunId).toBeNull();
    const failedCases = firstRun.report.cases.filter(
      (item) => !item.hit || !item.citationCompliant || item.error,
    );
    expect(failedCases).toHaveLength(1);
    expect(failedCases[0]?.question).toContain('量子引力咖啡机');
    expect(failedCases[0]?.hit).toBe(false);

    const secondRunResponse = await inject('POST', '/api/v1/kb/eval/runs', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {},
    });
    expect(secondRunResponse.statusCode).toBe(201);
    const secondRun = data<{
      id: string;
      comparison: {
        previousRunId: string | null;
        previous: {
          hitRate: number;
          recallAtK: number;
          citationComplianceRate: number;
          avgLatencyMs: number;
        } | null;
        delta: {
          hitRate: number;
          recallAtK: number;
          citationComplianceRate: number;
          avgLatencyMs: number;
        } | null;
      };
    }>(secondRunResponse);
    expect(secondRun.id).not.toBe(firstRun.id);
    expect(secondRun.comparison.previousRunId).toBe(firstRun.id);
    expect(secondRun.comparison.previous).toMatchObject({
      hitRate: 0.9,
      recallAtK: 0.9,
      citationComplianceRate: 1,
    });
    expect(secondRun.comparison.delta).toMatchObject({
      hitRate: 0,
      recallAtK: 0,
      citationComplianceRate: 0,
    });
    expect(typeof secondRun.comparison.delta?.avgLatencyMs).toBe('number');

    const runsList = await inject('GET', '/api/v1/kb/eval/runs?page=1&pageSize=10', {
      cookie: adminCookie,
    });
    expect(runsList.statusCode).toBe(200);
    expect(data<{ total: number }>(runsList).total).toBe(2);

    const detail = await inject('GET', `/api/v1/kb/eval/runs/${firstRun.id}`, {
      cookie: adminCookie,
    });
    expect(detail.statusCode).toBe(200);
    expect(data<{ id: string; totalCases: number }>(detail)).toMatchObject({
      id: firstRun.id,
      totalCases: 10,
    });

    const unauth = await inject('GET', '/api/v1/kb/eval/runs');
    expect(unauth.statusCode).toBe(401);
  });
});