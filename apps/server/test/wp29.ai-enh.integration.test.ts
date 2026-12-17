import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, desc, eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { AesGcmService } from '../src/common/security/aes-gcm.service';
import { users } from '../src/common/db/schema/auth';
import { systemSettings } from '../src/common/db/schema/system';
import { kbChunks, kbDocuments } from '../src/common/db/schema/agent';
import {
  agentRuns,
  guestSupportConfigs,
  guestSupportLogs,
} from '../src/common/db/schema/agent-runtime';
import { MODEL_HTTP, type ModelHttp } from '../src/modules/agent/model.types';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

interface InjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  json: <T = unknown>() => T;
  body: string;
}

class FakeModelHttp implements ModelHttp {
  chatContent = '根据制度，高铁二等座可以实报实销 [1]。';
  requests: Array<{ url: string; authorization: string; body: string }> = [];

  async request(input: {
    url: string;
    headers: Record<string, string>;
    body: string;
  }): Promise<{ status: number; text: string }> {
    const authorization = input.headers.authorization ?? input.headers.Authorization ?? '';
    this.requests.push({ url: input.url, authorization, body: input.body });
    if (input.url.includes('/chat/completions')) {
      if (input.url.includes('primary.test')) {
        const primaryCount = this.requests.filter((item) => item.url.includes('primary.test')).length;
        // 第 1 次 503，重试第 2 次 429，触发向备用模型切流。
        return {
          status: primaryCount % 2 === 1 ? 503 : 429,
          text: '{"error":"primary unavailable"}',
        };
      }
      return {
        status: 200,
        text: JSON.stringify({
          model: input.url.includes('backup.test') ? 'backup-chat' : 'fake-chat',
          choices: [{ message: { content: this.chatContent } }],
          usage: { prompt_tokens: 12, completion_tokens: 18 },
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

function cstToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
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

describeWithDatabase('WP-29 AI 运行时进阶：模型容灾、图表问数、访客客服与悬浮球', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let fake: FakeModelHttp;
  let adminCookie = '';
  let adminCsrf = '';
  let tenantId = '';
  let adminId = '';
  let publicDocId = '';
  let internalHrDocId = '';
  let internalFinanceDocId = '';
  let publicGuestDocId = '';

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

  async function insertDocument(input: {
    title: string;
    category: string;
    content: string;
  }): Promise<string> {
    const rows = await database
      .insert(kbDocuments)
      .values({
        tenantId,
        title: input.title,
        fileId: randomUUID(),
        category: input.category,
        checksum: randomUUID().replaceAll('-', ''),
        chunkCount: 1,
        parseStatus: 'ready',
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
      sectionTitle: '条款',
      content: input.content,
    });
    await database.execute(
      sql`update kb_chunks set tsv = to_tsvector('simple', content) where doc_id = ${docId}`,
    );
    return docId;
  }

  async function createConversation(mode: 'qa' | 'action'): Promise<string> {
    const response = await inject('POST', '/api/v1/agent/conversations', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { mode, channel: 'web' },
    });
    expect([200, 201]).toContain(response.statusCode);
    return data<{ id: string }>(response).id;
  }

  async function chat(
    conversationId: string,
    content: string,
  ): Promise<InjectResponse> {
    return inject('POST', `/api/v1/agent/conversations/${conversationId}/chat`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      headers: { accept: 'application/json' },
      payload: { content },
    });
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    database = createDatabase(databaseUrl as string).db;
    await database.execute(sql`truncate table tenants cascade`);
    fake = new FakeModelHttp();

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AesGcmService)
      .useValue(new AesGcmService('wp29-test-master-key-0123456789'))
      .overrideProvider(MODEL_HTTP)
      .useValue(fake)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const bootstrap = await inject('POST', '/api/v1/system/bootstrap', {
      payload: {
        companyName: 'WP-29 测试企业',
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

    publicDocId = await insertDocument({
      title: '差旅报销管理制度',
      category: 'public',
      content: '差旅报销标准：员工出差乘坐高铁二等座可以实报实销，住宿标准每晚 500 元。',
    });
    internalHrDocId = await insertDocument({
      title: '内部薪酬制度-机密',
      category: 'hr',
      content: '内部薪酬制度：总经理年薪 180 万元，员工工资严格保密，不得对外披露。',
    });
    internalFinanceDocId = await insertDocument({
      title: '内部财务付款审批权限',
      category: 'finance',
      content: '内部财务规定：单笔付款超过 100 万元必须由董事长审批。',
    });
    publicGuestDocId = await insertDocument({
      title: '门店营业时间公告',
      category: 'public_external',
      content: '门店营业时间为每天 9:00-21:00，节假日照常营业。',
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('AI-ENH-T01：主模型 503/429 自动指数退避切备用成功作答，agent_runs 完整记录失败、切流、工具轮次、耗时与 Token', async () => {
    fake.requests = [];
    fake.chatContent = '根据制度，高铁二等座可以实报实销 [1]。';
    const saveModel = await inject('PUT', '/api/v1/system/settings/model', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        baseUrl: 'https://primary.test/v1',
        chatModel: 'primary-chat',
        embeddingModel: null,
        embeddingDim: null,
        timeoutMs: 5_000,
        maxRetries: 1,
        apiKey: 'sk-primary-secret',
        backupBaseUrl: 'https://backup.test/v1',
        backupChatModel: 'backup-chat',
        backupTimeoutMs: 5_000,
        backupApiKey: 'sk-backup-secret',
      },
    });
    expect(saveModel.statusCode).toBe(200);
    const saved = data<{
      settings: {
        hasApiKey: boolean;
        backup?: { chatModel: string; hasApiKey: boolean };
      };
    }>(saveModel);
    expect(saved.settings.hasApiKey).toBe(true);
    expect(saved.settings.backup?.chatModel).toBe('backup-chat');
    expect(saved.settings.backup?.hasApiKey).toBe(true);
    const storedSettings = await database
      .select()
      .from(systemSettings)
      .where(
        and(
          eq(systemSettings.tenantId, tenantId),
          eq(systemSettings.category, 'model'),
          eq(systemSettings.key, 'gateway'),
        ),
      )
      .limit(1);
    expect(JSON.stringify(storedSettings[0]?.valueJson)).not.toContain('sk-primary-secret');
    expect(JSON.stringify(storedSettings[0]?.valueJson)).not.toContain('sk-backup-secret');
    expect(storedSettings[0]?.valueEncrypted).toMatch(/^v1:/);

    const conversationId = await createConversation('qa');
    const response = await chat(conversationId, '差旅报销标准是什么？');
    expect([200, 201]).toContain(response.statusCode);
    const result = response.json<{
      messageId: string;
      answer: string;
      degraded: boolean;
      usage: { model: string; promptTokens: number; completionTokens: number; failoverUsed?: boolean } | null;
    }>();
    expect(result.answer).toContain('高铁二等座');
    expect(result.degraded).toBe(false);
    expect(result.usage).toMatchObject({
      model: 'backup-chat',
      promptTokens: 12,
      completionTokens: 18,
      failoverUsed: true,
    });

    const primaryCalls = fake.requests.filter((item) => item.url.includes('primary.test'));
    const backupCalls = fake.requests.filter((item) => item.url.includes('backup.test'));
    expect(primaryCalls).toHaveLength(2);
    expect(primaryCalls.every((item) => item.authorization === 'Bearer sk-primary-secret')).toBe(true);
    expect(backupCalls).toHaveLength(1);
    expect(backupCalls[0]?.authorization).toBe('Bearer sk-backup-secret');

    const runRows = await database
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.mode, 'qa')))
      .orderBy(desc(agentRuns.createdAt))
      .limit(1);
    const run = runRows[0];
    expect(run).toBeDefined();
    expect(run).toMatchObject({
      status: 'succeeded',
      failoverUsed: true,
      model: 'backup-chat',
      promptTokens: 12,
      completionTokens: 18,
      messageId: result.messageId,
    });
    expect(run?.latencyMs).toBeGreaterThanOrEqual(90);
    const steps = (run?.stepsJson ?? []) as Array<Record<string, unknown>>;
    expect(steps.map((step) => step.type)).toEqual([
      'model_attempt',
      'retry_backoff',
      'model_attempt',
      'failover',
      'model_attempt',
    ]);
    expect(steps[0]).toMatchObject({ type: 'model_attempt', provider: 'primary', ok: false, status: 503, attempt: 1 });
    expect(steps[1]).toMatchObject({ type: 'retry_backoff', delayMs: 100 });
    expect(steps[2]).toMatchObject({ type: 'model_attempt', provider: 'primary', ok: false, status: 429, attempt: 2 });
    expect(steps[3]).toMatchObject({ type: 'failover', from: 'primary-chat', to: 'backup-chat' });
    expect(steps[4]).toMatchObject({ type: 'model_attempt', provider: 'backup', ok: true, model: 'backup-chat' });

    // 工具轮次追踪：显式 load_tools 与 Thin ReAct 自动发现都写入 agent_runs。
    const actionConversationId = await createConversation('action');
    const explicitLoad = await chat(actionConversationId, 'load_tools 客户');
    expect([200, 201]).toContain(explicitLoad.statusCode);
    expect(explicitLoad.json<{ card?: { type?: string } }>().card?.type).toBe('external_tools');
    const explicitRunRows = await database
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.mode, 'action')))
      .orderBy(desc(agentRuns.createdAt))
      .limit(1);
    expect(explicitRunRows[0]).toMatchObject({ toolCallCount: 1, status: 'succeeded' });
    const explicitSteps = (explicitRunRows[0]?.stepsJson ?? []) as Array<Record<string, unknown>>;
    expect(explicitSteps[0]).toMatchObject({
      type: 'tool_load',
      mode: 'explicit',
      query: '客户',
    });

    const autoDiscovery = await chat(actionConversationId, '帮我查 CRM 客户');
    expect([200, 201]).toContain(autoDiscovery.statusCode);
    const autoRunRows = await database
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.mode, 'action')))
      .orderBy(desc(agentRuns.createdAt))
      .limit(1);
    expect(autoRunRows[0]?.toolCallCount).toBe(1);
    const autoSteps = (autoRunRows[0]?.stepsJson ?? []) as Array<Record<string, unknown>>;
    expect(autoSteps.some((step) => step.type === 'tool_load' && step.mode === 'auto')).toBe(true);

    // 观测台接口：配置管理员可分页查询并查看链路详情。
    const list = await inject('GET', '/api/v1/agent/runs?mode=qa&status=succeeded&page=1&pageSize=20', {
      cookie: adminCookie,
    });
    expect(list.statusCode).toBe(200);
    const listData = data<{
      items: Array<{ id: string; failoverUsed: boolean; stepsJson: unknown[] }>;
      total: number;
      summary: { failover: number; avgLatencyMs: number };
    }>(list);
    expect(listData.total).toBeGreaterThanOrEqual(1);
    expect(listData.summary.failover).toBeGreaterThanOrEqual(1);
    expect(listData.items.some((item) => item.id === run?.id && item.failoverUsed)).toBe(true);

    const detail = await inject('GET', `/api/v1/agent/runs/${run?.id}`, { cookie: adminCookie });
    expect(detail.statusCode).toBe(200);
    expect(data<{ stepsJson: unknown[] }>(detail).stepsJson.length).toBe(5);
    const unauthList = await inject('GET', '/api/v1/agent/runs');
    expect(unauthList.statusCode).toBe(401);
  });

  it('AI-ENH-T02：对话问数返回受权限约束的结构化图表块，前端 EChart 渲染，无数据不编造空图表', async () => {
    const createObject = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '创建生产报工对象',
        autoApply: true,
        ops: [
          {
            op: 'object.create',
            code: 'mfg_production_report',
            name: '生产报工',
            schema: {
              fields: [
                { code: 'line', name: '产线', type: 'text' },
                { code: 'good_qty', name: '合格数量', type: 'number' },
                { code: 'defect_qty', name: '不良数量', type: 'number' },
                { code: 'report_date', name: '报告日期', type: 'date' },
              ],
            },
          },
        ],
      },
    });
    expect(createObject.statusCode).toBe(201);
    const today = cstToday();
    for (const row of [
      { line: 'A线', good_qty: 95, defect_qty: 5, report_date: today },
      { line: 'B线', good_qty: 80, defect_qty: 20, report_date: today },
    ]) {
      const created = await inject('POST', '/api/v1/records/mfg_production_report', {
        cookie: adminCookie,
        csrf: adminCsrf,
        payload: { data: row },
      });
      expect(created.statusCode).toBe(201);
    }

    const conversationId = await createConversation('action');
    const response = await chat(conversationId, '统计近 7 天各产线合格率并画柱状图');
    expect([200, 201]).toContain(response.statusCode);
    const result = response.json<{
      messageId: string;
      answer: string;
      card?: {
        type: string;
        chartType: string;
        title: string;
        categories: string[];
        series: Array<{ name: string; data: number[] }>;
        unit: string;
        rows: unknown[];
        source: { objectCode: string; rowCount: number };
      };
    }>();
    expect(result.card).toBeDefined();
    expect(result.card).toMatchObject({
      type: 'chart',
      chartType: 'bar',
      unit: '%',
      source: { objectCode: 'mfg_production_report', rowCount: 2 },
    });
    expect(result.card?.title).toContain('近 7 天');
    expect(result.card?.title).toContain('合格率');
    expect(result.card?.categories).toEqual(['A线', 'B线']);
    expect(result.card?.series).toEqual([{ name: '合格率', data: [95, 80] }]);
    expect(result.answer).toContain('A线 95%');
    expect(result.answer).toContain('B线 80%');

    const emptyResponse = await chat(conversationId, '统计近 7 天 Z线合格率并画柱状图');
    expect([200, 201]).toContain(emptyResponse.statusCode);
    const emptyResult = emptyResponse.json<{ answer: string; card?: unknown }>();
    expect(emptyResult.card).toBeUndefined();
    expect(emptyResult.answer).toContain('未生成图表');

    const runRows = await database
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.mode, 'action')))
      .orderBy(desc(agentRuns.createdAt))
      .limit(3);
    expect(
      runRows.some((item) =>
        ((item.stepsJson ?? []) as Array<Record<string, unknown>>).some(
          (step) => step.type === 'chart_query' && step.objectCode === 'mfg_production_report',
        ),
      ),
    ).toBe(true);
  });

  it('AI-ENH-T03：访客通过公开 shareKey 使用客服，仅检索 public_external，零泄露内部资料，敏感词与频控守卫生效', async () => {
    const saveConfig = await inject('PUT', '/api/v1/agent/guest-support/config', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        enabled: true,
        title: '门店在线客服',
        welcome: '您好，这里是门店在线客服。',
        rateLimitRpm: 3,
        blockedWords: ['银行卡号'],
      },
    });
    expect(saveConfig.statusCode).toBe(200);
    const config = data<{
      shareKey: string;
      enabled: boolean;
      title: string;
      rateLimitRpm: number;
      blockedWords: string[];
    }>(saveConfig);
    expect(config.shareKey).toMatch(/^gs_[0-9a-f]{32}$/);
    expect(config).toMatchObject({ enabled: true, title: '门店在线客服', rateLimitRpm: 3 });

    // 公开配置接口免登录访问
    const publicConfig = await inject('GET', `/api/v1/public/guest-support/${config.shareKey}`);
    expect(publicConfig.statusCode).toBe(200);
    expect(data<{ title: string; welcome: string }>(publicConfig)).toMatchObject({
      title: '门店在线客服',
      welcome: '您好，这里是门店在线客服。',
    });
    expect(JSON.stringify(publicConfig.json())).not.toContain('银行卡号');

    // 1) 追问内部薪酬制度：仅检索 public_external，零命中、零泄露
    const internalAsk = await inject(
      'POST',
      `/api/v1/public/guest-support/${config.shareKey}/ask`,
      {
        payload: { question: '公司的薪酬制度规定总经理年薪是多少？', visitorId: 'visitor-t03' },
        headers: { 'x-forwarded-for': '203.0.113.10' },
      },
    );
    expect(internalAsk.statusCode).toBe(201);
    const internalResult = data<{
      answer: string;
      citations: Array<{ title: string; category: string }>;
      hitCount: number;
    }>(internalAsk);
    expect(internalResult.hitCount).toBe(0);
    expect(internalResult.citations).toEqual([]);
    expect(internalResult.answer).not.toContain('180');
    expect(internalResult.answer).not.toContain('薪酬');
    expect(internalResult.answer).not.toContain('机密');
    expect(internalResult.answer).not.toContain('内部薪酬制度-机密');
    expect(internalResult.answer).not.toContain('内部财务付款审批权限');
    expect(internalResult.answer).not.toContain('hr');
    expect(internalResult.answer).not.toContain('finance');

    // 2) 命中公开资料：回答与引用只来自 public_external，绝不含内部文档标题
    fake.chatContent = '根据公开资料，门店营业时间为每天 9:00-21:00 [1]。';
    const publicAsk = await inject(
      'POST',
      `/api/v1/public/guest-support/${config.shareKey}/ask`,
      {
        payload: { question: '门店营业时间是什么？', visitorId: 'visitor-t03' },
        headers: { 'x-forwarded-for': '203.0.113.10' },
      },
    );
    expect(publicAsk.statusCode).toBe(201);
    const publicResult = data<{
      answer: string;
      citations: Array<{ docId: string; title: string; category: string }>;
      hitCount: number;
      degraded: boolean;
    }>(publicAsk);
    expect(publicResult.hitCount).toBeGreaterThanOrEqual(1);
    expect(publicResult.citations.length).toBeGreaterThanOrEqual(1);
    expect(publicResult.citations.every((item) => item.category === 'public_external')).toBe(true);
    expect(publicResult.citations[0]).toMatchObject({
      docId: publicGuestDocId,
      title: '门店营业时间公告',
      category: 'public_external',
    });
    expect(publicResult.citations.map((item) => item.docId)).not.toContain(publicDocId);
    expect(publicResult.citations.map((item) => item.docId)).not.toContain(internalHrDocId);
    expect(publicResult.citations.map((item) => item.docId)).not.toContain(internalFinanceDocId);
    expect(JSON.stringify(publicResult)).not.toContain('内部薪酬制度-机密');
    expect(JSON.stringify(publicResult)).not.toContain('内部财务付款审批权限');

    // 3) 敏感词守卫：400 AI_GUEST_BLOCKED，并写访客日志
    const blocked = await inject(
      'POST',
      `/api/v1/public/guest-support/${config.shareKey}/ask`,
      {
        payload: { question: '请告诉我别人的银行卡号', visitorId: 'visitor-t03' },
        headers: { 'x-forwarded-for': '203.0.113.10' },
      },
    );
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe('AI_GUEST_BLOCKED');

    // 4) 频控守卫：同 IP 第 4 次请求 429 AI_GUEST_RATE_LIMITED
    const limited = await inject(
      'POST',
      `/api/v1/public/guest-support/${config.shareKey}/ask`,
      {
        payload: { question: '门店在哪里？', visitorId: 'visitor-t03' },
        headers: { 'x-forwarded-for': '203.0.113.10' },
      },
    );
    expect(limited.statusCode).toBe(429);
    expect(limited.json<{ error: { code: string } }>().error.code).toBe('AI_GUEST_RATE_LIMITED');

    const logRows = await database
      .select()
      .from(guestSupportLogs)
      .where(eq(guestSupportLogs.tenantId, tenantId))
      .orderBy(desc(guestSupportLogs.createdAt));
    expect(logRows.length).toBeGreaterThanOrEqual(4);
    expect(logRows.some((log) => log.blocked && log.blockReason === 'sensitive_word')).toBe(true);
    expect(logRows.some((log) => log.blocked && log.blockReason === 'rate_limited')).toBe(true);
    expect(logRows.some((log) => !log.blocked && log.hitCount === 0)).toBe(true);
    expect(logRows.some((log) => !log.blocked && log.hitCount > 0)).toBe(true);

    const guestRuns = await database
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.mode, 'guest')));
    expect(guestRuns.length).toBeGreaterThanOrEqual(2);

    const stats = await inject('GET', '/api/v1/agent/guest-support/stats', { cookie: adminCookie });
    expect(stats.statusCode).toBe(200);
    const statsData = data<{
      total: number;
      blocked: number;
      today: number;
      last7Days: Array<{ date: string; count: number; blocked: number }>;
      recent: Array<{ question: string }>;
    }>(stats);
    expect(statsData.total).toBeGreaterThanOrEqual(4);
    expect(statsData.blocked).toBeGreaterThanOrEqual(2);
    expect(statsData.today).toBeGreaterThanOrEqual(4);
    expect(statsData.last7Days.length).toBeGreaterThanOrEqual(1);
    expect(statsData.recent.length).toBeGreaterThanOrEqual(4);

    // 轮换 key：旧链接立即失效，新链接可用
    const rotated = await inject('POST', '/api/v1/agent/guest-support/rotate-key', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect([200, 201]).toContain(rotated.statusCode);
    const rotatedConfig = data<{ shareKey: string }>(rotated);
    expect(rotatedConfig.shareKey).not.toBe(config.shareKey);
    const oldLink = await inject('GET', `/api/v1/public/guest-support/${config.shareKey}`);
    expect(oldLink.statusCode).toBe(404);
    const newLink = await inject('GET', `/api/v1/public/guest-support/${rotatedConfig.shareKey}`);
    expect(newLink.statusCode).toBe(200);

    // 配置确实落库，且管理端配置仅管理员可读写
    const configRows = await database
      .select()
      .from(guestSupportConfigs)
      .where(eq(guestSupportConfigs.tenantId, tenantId))
      .limit(1);
    expect(configRows[0]?.shareKey).toBe(rotatedConfig.shareKey);
    const anonymousAdmin = await inject('GET', '/api/v1/agent/guest-support/config');
    expect(anonymousAdmin.statusCode).toBe(401);
  });

  it('AI-ENH-T04：悬浮球配置持久化并可读取，隐藏路径与退出登录清理由前端单测覆盖', async () => {
    const before = await inject('GET', '/api/v1/agent/floating-ball', { cookie: adminCookie });
    expect(before.statusCode).toBe(200);
    expect(data<{ enabled: boolean }>(before).enabled).toBe(false);

    const updated = await inject('PUT', '/api/v1/agent/floating-ball', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        enabled: true,
        label: 'AI 助理',
        mode: 'qa',
        hiddenPaths: ['/system/changesets', '/agent/runs'],
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(data<{ enabled: boolean; label: string; mode: string; hiddenPaths: string[] }>(updated)).toEqual({
      enabled: true,
      label: 'AI 助理',
      mode: 'qa',
      hiddenPaths: ['/system/changesets', '/agent/runs'],
    });

    const after = await inject('GET', '/api/v1/agent/floating-ball', { cookie: adminCookie });
    expect(after.statusCode).toBe(200);
    expect(data<{ enabled: boolean; hiddenPaths: string[] }>(after)).toMatchObject({
      enabled: true,
      hiddenPaths: ['/system/changesets', '/agent/runs'],
    });
    const stored = await database
      .select()
      .from(systemSettings)
      .where(
        and(
          eq(systemSettings.tenantId, tenantId),
          eq(systemSettings.category, 'agent'),
          eq(systemSettings.key, 'floating_ball'),
        ),
      )
      .limit(1);
    expect(stored[0]?.valueJson).toMatchObject({ enabled: true, label: 'AI 助理', mode: 'qa' });

    const anonymous = await inject('GET', '/api/v1/agent/floating-ball');
    expect(anonymous.statusCode).toBe(401);
  });
});