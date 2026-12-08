import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import multipart from '@fastify/multipart';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { AesGcmService } from '../src/common/security/aes-gcm.service';
import { systemSettings, tenants } from '../src/common/db/schema/system';
import { users } from '../src/common/db/schema/auth';
import { auditLogs } from '../src/common/db/schema/report';
import { kbChunks, kbDocuments } from '../src/common/db/schema/agent';
import { AgentRepository } from '../src/modules/agent/agent.repository';
import { ModelService } from '../src/modules/agent/model.service';
import { MODEL_HTTP, type ModelHttp } from '../src/modules/agent/model.types';
import { QaService } from '../src/modules/agent/qa.service';
import { KbService } from '../src/modules/kb/kb.service';
import type { AuthContext } from '../src/modules/auth/auth.types';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

class FakeModelHttp implements ModelHttp {
  failChat = false;
  failEmbed = false;
  chatAnswer = '根据制度，高铁二等座可以实报实销 [1]。';
  embeddingDim = 1_024;

  async request(input: { url: string; body: string }) {
    if (this.failChat && input.url.includes('/chat/completions')) {
      return { status: 503, text: '{"error":"down"}' };
    }
    if (this.failEmbed && input.url.includes('/embeddings')) {
      return { status: 503, text: '{"error":"down"}' };
    }
    if (input.url.includes('/chat/completions')) {
      return {
        status: 200,
        text: JSON.stringify({
          model: 'fake-chat',
          choices: [{ message: { content: this.chatAnswer } }],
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
          embedding: Array.from({ length: this.embeddingDim }, (_, index) => (index === 0 ? 1 : 0)),
        })),
        usage: { prompt_tokens: body.input.length },
      }),
    };
  }
}

describeWithDatabase('WP-20 模型网关与知识库问答', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let pool: { end: () => Promise<void> };
  let fake: FakeModelHttp;
  let tenantId = '';
  let userId = '';
  let auth: AuthContext;
  let qa: QaService;
  let kb: KbService;
  let model: ModelService;
  let publicDocId = '';
  let restrictedDocId = '';

  async function insertDocument(input: {
    title: string;
    category: string;
    content: string;
    embeddingDim?: number;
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
        uploadedBy: userId,
      })
      .returning({ id: kbDocuments.id });
    const docId = rows[0]?.id;
    if (!docId) throw new Error('测试文档插入失败');
    await database.insert(kbChunks).values({
      tenantId,
      docId,
      seq: 0,
      sectionTitle: '标准',
      content: input.content,
      ...(input.embeddingDim
        ? {
            embeddingDim: input.embeddingDim,
            embedding: Array.from({ length: input.embeddingDim }, (_, index) =>
              index === 0 ? 1 : 0,
            ),
          }
        : {}),
    });
    await database.execute(
      sql`update kb_chunks set tsv = to_tsvector('simple', content) where doc_id = ${docId}`,
    );
    return docId;
  }

  function cookieHeader(response: { headers: Record<string, unknown> }): string {
    const raw = response.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
    return list.map((item) => String(item).split(';')[0]).join('; ');
  }

  function cookieValue(response: { headers: Record<string, unknown> }, name: string): string {
    const raw = response.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
    const found = list.map(String).find((item) => item.startsWith(`${name}=`));
    return found ? decodeURIComponent(found.slice(name.length + 1).split(';')[0] ?? '') : '';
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

  async function loginAndChangePassword(): Promise<{ cookie: string; csrf: string }> {
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp20admin', password: 'Atlas-WP20-strong!' },
    });
    const firstCookie = cookieHeader(first);
    const firstCsrf = cookieValue(first, 'atlas_csrf');
    const changed = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: { cookie: firstCookie, 'x-csrf-token': firstCsrf },
      payload: { currentPassword: 'Atlas-WP20-strong!', newPassword: 'Atlas-WP20-strong2!' },
    });
    if (changed.statusCode !== 200) throw new Error(`改密失败：${changed.body}`);
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp20admin', password: 'Atlas-WP20-strong2!' },
    });
    if (second.statusCode !== 200) throw new Error(`登录失败：${second.body}`);
    return { cookie: cookieHeader(second), csrf: cookieValue(second, 'atlas_csrf') };
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    const created = createDatabase(databaseUrl);
    database = created.db;
    pool = created.pool;
    await database.execute(sql`truncate table tenants cascade`);
    fake = new FakeModelHttp();

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AesGcmService)
      .useValue(new AesGcmService('wp20-test-master-key-0123456789'))
      .overrideProvider(MODEL_HTTP)
      .useValue(fake)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 10 } });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    await app.inject({
      method: 'POST',
      url: '/api/v1/system/bootstrap',
      payload: {
        companyName: 'WP20 测试企业',
        adminUsername: 'wp20admin',
        adminName: 'WP20 管理员',
        adminPassword: 'Atlas-WP20-strong!',
      },
    });
    const tenantRows = await database.select().from(tenants).limit(1);
    const userRows = await database.select().from(users).limit(1);
    const tenant = tenantRows[0];
    const user = userRows[0];
    if (!tenant || !user) throw new Error('测试租户初始化失败');
    tenantId = tenant.id;
    userId = user.id;
    auth = {
      tenant,
      user,
      session: { ip: '127.0.0.1' },
      via: 'web',
      currentUser: {
        id: user.id,
        username: user.username,
        name: user.name,
        isConfigAdmin: false,
        permissions: ['kb:read:public', 'kb:manage'],
        dataScope: 'self',
        configVersion: tenant.configVersion,
        mustChangePassword: false,
      },
    } as unknown as AuthContext;

    qa = app.get(QaService);
    kb = app.get(KbService);
    model = app.get(ModelService);
    const agentRepo = app.get(AgentRepository);
    expect(agentRepo).toBeTruthy();

    publicDocId = await insertDocument({
      title: '差旅报销制度',
      category: 'public',
      content: '员工出差高铁二等座实报实销，住宿一线城市不超过 600 元。',
    });
    restrictedDocId = await insertDocument({
      title: '薪酬制度',
      category: 'hr',
      content: '总监年薪 200 万，员工薪酬严格保密。',
    });
    await insertDocument({
      title: '交通补贴说明',
      category: 'public',
      content: '市内交通补贴按实际发生额报销。',
      embeddingDim: 1_024,
    });

    await model.saveConfig(tenantId, userId, {
      baseUrl: 'http://model.internal/v1',
      chatModel: 'fake-chat',
      embeddingModel: 'fake-embed',
      embeddingDim: 1_024,
      apiKey: 'wp20-secret-key',
    });
    fake.embeddingDim = 1_024;
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it('模型配置的 API Key 加密落库并掩码返回，连通测试可用', async () => {
    const settings = await model.getSettings(tenantId);
    expect(settings.hasApiKey).toBe(true);
    expect(settings.apiKeyMasked).toBe('******');
    expect(settings).not.toHaveProperty('apiKey');
    const rows = await database
      .select({
        encrypted: systemSettings.valueEncrypted,
        value: systemSettings.valueJson,
      })
      .from(systemSettings)
      .where(
        sql`${systemSettings.tenantId} = ${tenantId} and ${systemSettings.category} = 'model'`,
      );
    expect(rows[0]?.encrypted).toMatch(/^v1:/);
    expect(rows[0]?.encrypted).not.toContain('wp20-secret-key');
    expect(JSON.stringify(rows[0]?.value)).not.toContain('wp20-secret-key');
    const tested = await model.testConnection(tenantId, userId);
    expect(tested.ok).toBe(true);
    expect(tested.model).toBe('fake-chat');
  });

  it('SEC-T04 普通员工问受限薪酬资料时不泄露原文与标题并写审计', async () => {
    fake.failChat = false;
    const conversation = await qa.createConversation(auth, { mode: 'qa', channel: 'web' });
    const result = await qa.chat(auth, conversation.id, { content: '薪酬制度里总监年薪多少' });
    expect(result.answer).toContain('无权查看');
    expect(result.answer).not.toContain('薪酬制度');
    expect(result.answer).not.toContain('200 万');
    expect(result.citations).toEqual([]);
    const audits = await database
      .select({ action: auditLogs.action, result: auditLogs.result })
      .from(auditLogs)
      .where(sql`${auditLogs.tenantId} = ${tenantId} and ${auditLogs.action} = 'agent.guard_hit'`);
    expect(audits.some((audit) => audit.result === 'denied')).toBe(true);
  });

  it('授权范围内回答带引用，出站守卫删除越界引用', async () => {
    fake.failChat = false;
    fake.chatAnswer = '高铁二等座可以实报实销 [1]，不受理的引用 [9] 应被删除。';
    const conversation = await qa.createConversation(auth, { mode: 'qa', channel: 'web' });
    const result = await qa.chat(auth, conversation.id, { content: '出差坐高铁怎么报销' });
    expect(result.answer).toContain('[1]');
    expect(result.answer).not.toContain('[9]');
    expect(result.citations.some((citation) => citation.title === '差旅报销制度')).toBe(true);
    expect(result.guardHits.invalidCitations).toContain(9);
    expect(result.usage?.promptTokens).toBe(12);
  });

  it('出站守卫遮盖无权文档标题', async () => {
    fake.failChat = false;
    fake.chatAnswer = '《薪酬制度》规定了薪酬，但这里只能引用公开制度 [1]。';
    const conversation = await qa.createConversation(auth, { mode: 'qa', channel: 'web' });
    const result = await qa.chat(auth, conversation.id, { content: '制度里报销怎么规定' });
    expect(result.answer).not.toContain('薪酬制度');
    expect(result.answer).toContain('受限资料');
    expect(result.guardHits.redactedTitles).toContain('薪酬制度');
  });

  it('OPS-T03 模型不可用时降级为抽取式原文摘要', async () => {
    fake.failChat = true;
    const conversation = await qa.createConversation(auth, { mode: 'qa', channel: 'web' });
    const result = await qa.chat(auth, conversation.id, { content: '出差坐高铁怎么报销' });
    expect(result.degraded).toBe(true);
    expect(result.answer).toContain('高铁二等座');
    expect(result.answer).toContain('[1]');
    expect(result.usage).toBeNull();
  });

  it('OPS-T04 1024→1536 维切换期间不报错，重嵌入后启用新维度检索', async () => {
    fake.failChat = false;
    fake.failEmbed = false;
    fake.embeddingDim = 1_536;
    await model.saveConfig(tenantId, userId, {
      baseUrl: 'http://model.internal/v1',
      chatModel: 'fake-chat',
      embeddingModel: 'fake-embed',
      embeddingDim: 1_536,
    });
    const before = await model.getConfig(tenantId);
    expect(before?.activeEmbeddingDim).toBe(1_024);

    const during = await kb.retrieve(auth, '通勤');
    expect(during.hits).toHaveLength(0);

    const processed = await kb.reembedTenant(tenantId);
    expect(processed).toBeGreaterThan(0);
    const after = await model.getConfig(tenantId);
    expect(after?.activeEmbeddingDim).toBe(1_536);

    const vectorHit = await kb.retrieve(auth, '通勤');
    expect(vectorHit.hits.length).toBeGreaterThan(0);
    expect(vectorHit.hits.every((hit) => hit.category === 'public')).toBe(true);
    expect(vectorHit.hits.some((hit) => hit.title === '交通补贴说明')).toBe(true);
    expect(vectorHit.hits.every((hit) => hit.docId !== restrictedDocId)).toBe(true);
  });

  it('HTTP：登录态读写模型设置不泄露密钥，上传文档异步解析并可 JSON/SSE 问答', async () => {
    const { cookie, csrf } = await loginAndChangePassword();

    const settingsResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/system/settings/model',
      headers: { cookie },
    });
    expect(settingsResponse.statusCode).toBe(200);
    const settingsBody = settingsResponse.json() as { data: { values: Record<string, unknown> } };
    expect(settingsBody.data.values.hasApiKey).toBe(true);
    expect(settingsBody.data.values).not.toHaveProperty('apiKey');

    fake.embeddingDim = 2_000;
    const updateResponse = await app.inject({
      method: 'PUT',
      url: '/api/v1/system/settings/model',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: {
        baseUrl: 'http://model.internal/v1',
        chatModel: 'fake-chat',
        embeddingModel: 'fake-embed',
        embeddingDim: 2_000,
        apiKey: 'wp20-http-secret',
      },
    });
    expect(updateResponse.statusCode).toBe(200);
    const updateBody = updateResponse.json() as {
      data: { settings: Record<string, unknown>; embeddingChanged: boolean };
    };
    expect(updateBody.data.embeddingChanged).toBe(true);
    expect(updateBody.data.settings).not.toHaveProperty('apiKey');

    const upload = multipartBody(
      '报销制度.md',
      Buffer.from('# 报销制度\n\n员工出差高铁二等座实报实销。\n', 'utf8'),
    );
    const uploadResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/kb/documents?category=public&title=' + encodeURIComponent('HTTP 上传制度'),
      headers: {
        cookie,
        'x-csrf-token': csrf,
        'content-type': `multipart/form-data; boundary=${upload.boundary}`,
      },
      payload: upload.body,
    });
    expect(uploadResponse.statusCode).toBe(201);
    const uploaded = uploadResponse.json() as { data: { id: string; parseStatus: string } };

    let parsed: { parseStatus: string; chunkCount: number } | undefined;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const rows = await database
        .select({ parseStatus: kbDocuments.parseStatus, chunkCount: kbDocuments.chunkCount })
        .from(kbDocuments)
        .where(sql`${kbDocuments.id} = ${uploaded.data.id}`);
      parsed = rows[0];
      if (parsed?.parseStatus === 'ready' && parsed.chunkCount > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(parsed?.parseStatus).toBe('ready');
    expect(parsed?.chunkCount).toBeGreaterThan(0);

    const conversationResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/agent/conversations',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { mode: 'qa', channel: 'web' },
    });
    expect(conversationResponse.statusCode).toBe(201);
    const conversationId = (conversationResponse.json() as { data: { id: string } }).data.id;

    fake.chatAnswer = '高铁二等座可以实报实销 [1]。';
    const jsonResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/agent/conversations/${conversationId}/chat`,
      headers: {
        cookie,
        'x-csrf-token': csrf,
        accept: 'application/json',
      },
      payload: { content: '出差坐高铁怎么报销' },
    });
    expect(jsonResponse.statusCode).toBe(201);
    const jsonBody = jsonResponse.json() as { answer: string; citations: unknown[] };
    expect(jsonBody.answer).toContain('[1]');
    expect(jsonBody.citations.length).toBeGreaterThan(0);

    const sseResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/agent/conversations/${conversationId}/chat`,
      headers: { cookie, 'x-csrf-token': csrf, accept: 'text/event-stream' },
      payload: { content: '出差坐高铁怎么报销' },
    });
    expect(sseResponse.statusCode).toBe(200);
    expect(sseResponse.body).toContain('event: meta');
    expect(sseResponse.body).toContain('event: delta');
    expect(sseResponse.body).toContain('event: done');
  });
});
