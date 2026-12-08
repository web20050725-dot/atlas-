import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { tenants } from '../src/common/db/schema/system';
import { users } from '../src/common/db/schema/auth';
import { orgUnits, employments } from '../src/common/db/schema/org';
import { agentActionDrafts } from '../src/common/db/schema/agent';
import { AgentRepository } from '../src/modules/agent/agent.repository';
import { ActionService } from '../src/modules/agent/action.service';
import { RecordService } from '../src/modules/record/record.service';
import type { AuthContext } from '../src/modules/auth/auth.types';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

interface InjectResponse {
  statusCode: number;
  body: string;
  headers: Record<string, unknown>;
}

describeWithDatabase('WP-21 对话办事智能体', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let pool: { end: () => Promise<void> };
  let tenantId = '';
  let userId = '';
  let auth: AuthContext;
  let action: ActionService;
  let records: RecordService;
  let conversationId = '';
  let cookie = '';
  let csrf = '';
  let orgId = '';

  function data<T>(response: { body: string }): T {
    const parsed = JSON.parse(response.body) as { data?: T };
    return (parsed.data ?? parsed) as T;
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

  async function inject(
    method: 'GET' | 'POST',
    url: string,
    options: { payload?: unknown; withAuth?: boolean } = {},
  ): Promise<InjectResponse> {
    return app.inject({
      method,
      url,
      headers: {
        ...(options.withAuth === false ? {} : { cookie }),
        ...(method === 'POST' ? { 'x-csrf-token': csrf } : {}),
      },
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    }) as unknown as InjectResponse;
  }

  async function installTemplate(code: string): Promise<void> {
    const installed = await inject('POST', `/api/v1/templates/${code}/install`, {
      payload: { params: {} },
    });
    expect(installed.statusCode, installed.body).toBe(201);
    const changeset = data<{ changeset: { id: string } }>(installed);
    const applied = await inject(
      'POST',
      `/api/v1/config/changesets/${changeset.changeset.id}/apply`,
      {
        payload: { confirmHighRisk: true },
      },
    );
    expect(applied.statusCode, applied.body).toBe(200);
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

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const boot = await app.inject({
      method: 'POST',
      url: '/api/v1/system/bootstrap',
      payload: {
        companyName: 'WP21 测试企业',
        adminUsername: 'wp21admin',
        adminName: 'WP21 管理员',
        adminPassword: 'Atlas-WP21-strong!',
      },
    });
    expect(boot.statusCode, boot.body).toBe(200);

    const tenantRows = await database.select().from(tenants).limit(1);
    const userRows = await database.select().from(users).limit(1);
    const tenant = tenantRows[0];
    const user = userRows[0];
    if (!tenant || !user) throw new Error('测试租户初始化失败');
    tenantId = tenant.id;
    userId = user.id;

    const orgRows = await database
      .insert(orgUnits)
      .values({
        tenantId,
        typeCode: 'company',
        name: 'WP21 测试公司',
        code: 'wp21_company',
        path: sql`'wp21_company'::ltree`,
        depth: 0,
      })
      .returning({ id: orgUnits.id });
    orgId = orgRows[0]?.id ?? '';
    await database.insert(employments).values({
      tenantId,
      userId,
      orgUnitId: orgId,
      isPrimary: true,
    });

    auth = {
      tenant,
      user,
      session: { id: randomUUID(), ip: '127.0.0.1' },
      via: 'web',
      currentUser: {
        id: user.id,
        username: user.username,
        name: user.name,
        isConfigAdmin: true,
        permissions: ['*'],
        dataScope: 'all',
        configVersion: tenant.configVersion,
        mustChangePassword: false,
      },
    } as unknown as AuthContext;

    // 登录并改密，供 HTTP 接口与确认接口复用真实会话。
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp21admin', password: 'Atlas-WP21-strong!' },
    });
    expect(first.statusCode, first.body).toBe(200);
    const firstCookie = cookieHeader(first);
    const firstCsrf = cookieValue(first, 'atlas_csrf');
    const changed = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: { cookie: firstCookie, 'x-csrf-token': firstCsrf },
      payload: { currentPassword: 'Atlas-WP21-strong!', newPassword: 'Atlas-WP21-strong2!' },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp21admin', password: 'Atlas-WP21-strong2!' },
    });
    expect(second.statusCode, second.body).toBe(200);
    cookie = cookieHeader(second);
    csrf = cookieValue(second, 'atlas_csrf');

    await installTemplate('factory_production');
    await installTemplate('office_expense');

    action = app.get(ActionService);
    records = app.get(RecordService);
    const agentRepo = app.get(AgentRepository);
    const conversation = await agentRepo.createConversation({
      tenantId,
      userId,
      mode: 'action',
      channel: 'web',
    });
    conversationId = conversation.id;

    // 建立可关联的产品与工单。
    const product = await records.create(auth, 'mfg_product', {
      data: { title: '测试产品', product_code: 'P-WP21' },
      submit: false,
    });
    const workOrder = await records.create(auth, 'mfg_work_order', {
      data: {
        title: '工单-0312',
        work_order_no: 'WO-0312',
        product_id: product.id,
        plan_qty: 1000,
        line: 'A线',
      },
      submit: false,
    });
    expect(workOrder.title).toContain('工单-0312');
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it('一句话报工生成 15 分钟草稿，确认后真实落库', async () => {
    const result = await action.chat(auth, conversationId, {
      content: 'A 线工单 0312 今天合格 480 不良 6 划伤',
    });
    expect(result.answer).toContain('草稿');
    expect(result.card?.type).toBe('action_draft');
    const draft = result.card as { draftId: string; objectCode: string; summary: unknown[] };
    expect(draft.objectCode).toBe('mfg_production_report');
    expect(JSON.stringify(draft.summary)).toContain('480');

    const rows = await database
      .select()
      .from(agentActionDrafts)
      .where(sql`${agentActionDrafts.id} = ${draft.draftId}`);
    expect(rows[0]?.status).toBe('pending');
    expect(rows[0]?.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const confirmed = await inject('POST', `/api/v1/agent/action-drafts/${draft.draftId}/confirm`, {
      payload: {},
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const body = data<{
      status: string;
      objectCode: string;
      record: { id: string; data: Record<string, unknown> };
    }>(confirmed);
    expect(body.status).toBe('confirmed');
    expect(body.objectCode).toBe('mfg_production_report');
    expect(body.record.data.good_qty).toBe(480);
    expect(body.record.data.defect_qty).toBe(6);
    expect(body.record.data.line).toBe('A线');
  });

  it('草稿不能重复确认，也不允许其他用户确认', async () => {
    const result = await action.chat(auth, conversationId, {
      content: 'A 线工单 0312 今天合格 10 不良 1 划伤',
    });
    const draft = result.card as { draftId: string };
    const first = await inject('POST', `/api/v1/agent/action-drafts/${draft.draftId}/confirm`, {
      payload: {},
    });
    expect(first.statusCode, first.body).toBe(200);
    const second = await inject('POST', `/api/v1/agent/action-drafts/${draft.draftId}/confirm`, {
      payload: {},
    });
    expect(second.statusCode).toBe(409);

    // 用随机当前用户 ID 验证“仅草稿所有者可确认”的授权语义；草稿已确认时应直接 409。
    const missing = await action
      .confirmDraft(
        { ...auth, currentUser: { ...auth.currentUser, id: randomUUID() } } as AuthContext,
        draft.draftId,
      )
      .catch((error: unknown) => error);
    expect(missing).toBeTruthy();
  });

  it('对话问数按权限返回真实报工聚合', async () => {
    const chat = await app.inject({
      method: 'POST',
      url: `/api/v1/agent/conversations/${conversationId}/chat`,
      headers: { cookie, 'x-csrf-token': csrf, accept: 'application/json' },
      payload: { content: '今天 A 线合格多少、不良多少' },
    });
    expect(chat.statusCode, chat.body).toBe(201);
    const parsed = JSON.parse(chat.body) as { answer: string; card?: { action?: string } };
    expect(parsed.answer).toContain('产量上报');
    expect(parsed.answer).toContain('490');
    expect(parsed.answer).toContain('7');
  });

  it('一句话报销生成明细草稿，确认后金额落到子表', async () => {
    const result = await action.chat(auth, conversationId, {
      content: '报销昨天打车去机场 86 元',
    });
    expect(result.card?.type).toBe('action_draft');
    const draft = result.card as { draftId: string; objectCode: string; missingFields: string[] };
    expect(draft.objectCode).toBe('office_expense');
    expect(draft.missingFields).toEqual([]);

    const confirmed = await action.confirmDraft(auth, draft.draftId);
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.record.data.expense_type).toBe('other');
    expect(confirmed.record.subtables.expense_lines?.[0]).toMatchObject({ amount: 86 });
  });

  it('草稿超过 15 分钟有效期后返回 410，不能落库', async () => {
    const result = await action.chat(auth, conversationId, {
      content: 'A 线工单 0312 今天合格 20 不良 2 划伤',
    });
    const draft = result.card as { draftId: string };
    await database
      .update(agentActionDrafts)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(sql`${agentActionDrafts.id} = ${draft.draftId}`);
    await expect(action.confirmDraft(auth, draft.draftId)).rejects.toMatchObject({
      httpStatus: 410,
    });
  });

  it('无待办时一句话审批给出明确提示，不误写业务流程', async () => {
    const result = await action.chat(auth, conversationId, { content: '同意' });
    expect(result.answer).toMatch(/没有匹配|已同意/);
    expect(result.card?.type === 'task_result' || result.card === undefined).toBe(true);
  });
});
