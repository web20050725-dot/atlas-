import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { desc, eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { tenants } from '../src/common/db/schema/system';
import { users } from '../src/common/db/schema/auth';
import { orgUnits, employments } from '../src/common/db/schema/org';
import { flowDefs } from '../src/common/db/schema/flow';
import { objectDefs } from '../src/common/db/schema/meta';
import { kbMissedQueries, guideTasks } from '../src/common/db/schema/agent';
import { AgentRepository } from '../src/modules/agent/agent.repository';
import { ConfigAgentService } from '../src/modules/agent/agent.config.service';
import { GuideService } from '../src/modules/agent/guide.service';
import { QaService } from '../src/modules/agent/qa.service';
import type { AuthContext } from '../src/modules/auth/auth.types';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

interface InjectResponse {
  statusCode: number;
  body: string;
  headers: Record<string, unknown>;
}

describeWithDatabase('WP-22 对话式配置智能体与碎片化引导', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let pool: { end: () => Promise<void> };
  let tenantId = '';
  let userId = '';
  let auth: AuthContext;
  let configAgent: ConfigAgentService;
  let guideService: GuideService;
  let qa: QaService;
  let conversationId = '';
  let cookie = '';
  let csrf = '';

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
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    options: { payload?: unknown; withAuth?: boolean } = {},
  ): Promise<InjectResponse> {
    return app.inject({
      method,
      url,
      headers: {
        ...(options.withAuth === false ? {} : { cookie }),
        ...(method === 'GET' ? {} : { 'x-csrf-token': csrf }),
      },
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    }) as unknown as InjectResponse;
  }

  async function apply(changesetId: string): Promise<void> {
    const response = await inject('POST', `/api/v1/config/changesets/${changesetId}/apply`, {
      payload: { confirmHighRisk: true },
    });
    expect(response.statusCode, response.body).toBe(200);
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
        companyName: 'WP22 配置测试企业',
        adminUsername: 'wp22admin',
        adminName: 'WP22 管理员',
        adminPassword: 'Atlas-WP22-strong!',
      },
    });
    expect(boot.statusCode, boot.body).toBe(200);

    const tenant = (await database.select().from(tenants).limit(1))[0];
    const user = (await database.select().from(users).limit(1))[0];
    if (!tenant || !user) throw new Error('测试租户初始化失败');
    tenantId = tenant.id;
    userId = user.id;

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

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp22admin', password: 'Atlas-WP22-strong!' },
    });
    expect(first.statusCode, first.body).toBe(200);
    const changed = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: {
        cookie: cookieHeader(first),
        'x-csrf-token': cookieValue(first, 'atlas_csrf'),
      },
      payload: { currentPassword: 'Atlas-WP22-strong!', newPassword: 'Atlas-WP22-strong2!' },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp22admin', password: 'Atlas-WP22-strong2!' },
    });
    expect(second.statusCode, second.body).toBe(200);
    cookie = cookieHeader(second);
    csrf = cookieValue(second, 'atlas_csrf');

    configAgent = app.get(ConfigAgentService);
    guideService = app.get(GuideService);
    qa = app.get(QaService);
    const createdConversation = await inject('POST', '/api/v1/agent/conversations', {
      payload: { mode: 'config', channel: 'web' },
    });
    expect(createdConversation.statusCode, createdConversation.body).toBe(201);
    conversationId = data<{ id: string }>(createdConversation).id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it('SEC-T05 普通员工不能进入配置智能体，也不会触发配置工具', async () => {
    const repo = app.get(AgentRepository);
    const limited = {
      ...auth,
      currentUser: {
        ...auth.currentUser,
        isConfigAdmin: false,
        permissions: [],
      },
    } as AuthContext;
    const conversation = await repo.createConversation({
      tenantId,
      userId,
      mode: 'config',
      channel: 'web',
    });
    await expect(
      configAgent.chat(limited, conversation.id, { content: '把采购审批改成不需要总经理' }),
    ).rejects.toMatchObject({ code: 'IAM_FORBIDDEN' });
  });

  it('CFG-T04 配置引导：三问收集并确认组织架构，发布后按业务重点生成初版模板变更集', async () => {
    const q1 = await configAgent.chat(auth, conversationId, { content: '1' });
    expect(q1.card?.type).toBe('config_questions');
    expect(q1.answer).toContain('第二问');
    const q2 = await configAgent.chat(auth, conversationId, {
      content: '80人，生产部、品质部、冲压车间',
    });
    expect(q2.card?.type).toBe('config_org_confirm');
    const orgConfirm = q2.card as {
      scale: string;
      departments: Array<{ name: string; type: string }>;
    };
    expect(orgConfirm.scale).toBe('80人');
    expect(orgConfirm.departments.map((item) => item.name)).toEqual(
      expect.arrayContaining(['生产部', '品质部', '冲压车间']),
    );

    // 确认组织架构后先生成组织变更集，发布后继续进入业务重点选择。
    const q3 = await configAgent.chat(auth, conversationId, { content: '确认' });
    expect(q3.card?.type).toBe('config_org_changeset');
    const orgCard = q3.card as { changesetId: string; title: string };
    expect(orgCard.title).toBe('初版组织架构');
    await apply(orgCard.changesetId);

    const orgs = await database.select().from(orgUnits).where(eq(orgUnits.tenantId, tenantId));
    expect(orgs.map((item) => item.name)).toEqual(
      expect.arrayContaining(['生产部', '品质部', '冲压车间']),
    );

    const q4 = await configAgent.chat(auth, conversationId, { content: '继续' });
    expect(q4.card?.type).toBe('config_org_summary');
    expect(q4.answer).toContain('组织架构');

    const q5 = await configAgent.chat(auth, conversationId, { content: '1,2' });
    expect(q5.card?.type, JSON.stringify(q5.card)).toBe('config_changeset');
    const card = q5.card as { changesetId: string; source: string };
    expect(card.source).toBe('template');

    const changesets = await database.execute(
      sql`select id, source, status from config_changesets where id = ${card.changesetId}`,
    );
    const row = (changesets.rows[0] ?? {}) as { source?: string; status?: string };
    expect(row.source).toBe('template');
    expect(row.status).toBe('validated');

    await apply(card.changesetId);
    const installed = await database.execute(
      sql`select count(*)::int as count from installed_templates where tenant_id = ${tenantId}`,
    );
    expect(Number((installed.rows[0] as { count?: number }).count ?? 0)).toBeGreaterThan(0);

    const map = data<{
      modules: Array<{ code: string; percent: number }>;
      tasks: Array<{ code: string; status: string }>;
    }>(await inject('GET', '/api/v1/agent/guide/map'));
    expect(map.tasks.some((item) => item.code === 'setup_production')).toBe(true);
    expect(map.modules.find((item) => item.code === 'production')?.percent).toBeGreaterThan(0);
  });

  it('CFG-T05 采购 5000 以下不经过总经理：生成变更集、展示影响、不自动发布', async () => {
    const versionBefore = await database
      .select({ version: tenants.configVersion })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    const result = await configAgent.chat(auth, conversationId, {
      content: '采购 5000 以下别给总经理批',
    });
    expect(result.card?.type, JSON.stringify(result.card)).toBe('config_changeset');
    const card = result.card as {
      changesetId: string;
      source: string;
      impact: { runningFlows: number; warnings: string[] };
      simulation: { runningFlows: number };
    };
    expect(card.source).toBe('agent');
    expect(card.simulation.runningFlows).toBe(card.impact.runningFlows);
    expect(result.answer).toContain('未发布');

    const versionAfterDraft = await database
      .select({ version: tenants.configVersion })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    expect(versionAfterDraft[0]?.version).toBe(versionBefore[0]?.version);

    await apply(card.changesetId);
    const flow = (
      await database
        .select()
        .from(flowDefs)
        .where(eq(flowDefs.tenantId, tenantId))
        .orderBy(desc(flowDefs.version))
        .limit(1)
    )[0];
    expect(flow?.code).toBe('office_purchase_req_flow');
    expect(JSON.stringify(flow?.definitionJson)).toContain('"value":"5000"');
  });

  it('按页面 focus 或对象关键词隐藏字段，仍只生成草稿', async () => {
    const result = await configAgent.chat(auth, conversationId, {
      content: '把付款凭证号字段隐藏',
      focus: { type: 'object', code: 'office_expense' },
    });
    expect(result.card?.type, JSON.stringify(result.card)).toBe('config_changeset');
    const card = result.card as { changesetId: string; objectCode: string; fieldCode: string };
    expect(card.objectCode).toBe('office_expense');
    expect(card.fieldCode).toBe('pay_voucher_no');
    await apply(card.changesetId);

    const object = (
      await database.select().from(objectDefs).where(eq(objectDefs.tenantId, tenantId))
    ).find((item) => item.code === 'office_expense');
    const schema = object?.schemaJson as {
      fields?: Array<{ code?: string; status?: string; hidden?: boolean }>;
    };
    const field = schema.fields?.find((item) => item.code === 'pay_voucher_no');
    expect(field?.status === 'hidden' || field?.hidden === true).toBe(true);
  });

  it('跨端续聊复用同一配置会话并保存摘要', async () => {
    const wechat = await qa.createConversation(auth, {
      mode: 'config',
      channel: 'wechat_clawbot',
    });
    expect(wechat.id).toBe(conversationId);
    const rows = await database.execute(
      sql`select summary, channel from agent_conversations where id = ${conversationId}`,
    );
    const row = rows.rows[0] as { summary?: string };
    expect(row.summary).toContain('行业=生产制造');
    expect(row.summary).toContain('部门=生产部');
  });

  it('每周信号扫描把重复未命中问题写入优化引导任务', async () => {
    await database.insert(kbMissedQueries).values(
      Array.from({ length: 5 }, () => ({
        tenantId,
        userId,
        question: '出差住宿标准是多少',
        channel: 'wechat_clawbot',
        resolved: false,
      })),
    );
    const created = await guideService.scanTenant(tenantId, true);
    expect(created).toBeGreaterThan(0);
    const tasks = await database.select().from(guideTasks).where(eq(guideTasks.tenantId, tenantId));
    const optimize = tasks.find((item) => item.code.startsWith('optimize_kb_'));
    expect(optimize).toBeTruthy();
    expect(optimize?.kind).toBe('optimize');
    expect(JSON.stringify(optimize?.evidenceJson)).toContain('出差住宿标准');
  });
});
