import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, desc, eq, sql } from 'drizzle-orm';
import * as XLSX from 'xlsx';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { AesGcmService } from '../src/common/security/aes-gcm.service';
import { users } from '../src/common/db/schema/auth';
import { automationRuns, domainEvents } from '../src/common/db/schema/automation';
import { publicForms, recordHistories, records } from '../src/common/db/schema/meta';
import { AutomationService } from '../src/modules/automation/automation.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

const PASSWORD = 'Atlas12345';

interface InjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  rawPayload?: Buffer;
  json: <T = unknown>() => T;
  body: string;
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

function findOrgId(items: Array<Record<string, unknown>>, code: string): string | null {
  for (const item of items) {
    if (item.code === code && typeof item.id === 'string') return item.id;
    const children = Array.isArray(item.children) ? (item.children as Array<Record<string, unknown>>) : [];
    const nested = findOrgId(children, code);
    if (nested) return nested;
  }
  return null;
}

const OBJECTS: Array<{
  code: string;
  name: string;
  schema: { fields: Array<Record<string, unknown>> };
}> = [
  {
    code: 'po',
    name: '采购订单',
    schema: {
      fields: [
        { code: 'title', name: '标题', type: 'text', required: true },
        { code: 'amount', name: '金额', type: 'number', required: true },
      ],
    },
  },
  {
    code: 'contract',
    name: '合同',
    schema: {
      fields: [
        { code: 'title', name: '标题', type: 'text', required: true },
        { code: 'paid', name: '已回款', type: 'number' },
      ],
    },
  },
  {
    code: 'payment',
    name: '回款记录',
    schema: {
      fields: [
        { code: 'title', name: '标题', type: 'text', required: true },
        { code: 'contract_id', name: '合同', type: 'text', required: true },
        { code: 'amount', name: '金额', type: 'number', required: true },
        { code: 'dept', name: '部门', type: 'text' },
        { code: 'month', name: '月份', type: 'text' },
      ],
    },
  },
  {
    code: 'dept_summary',
    name: '部门回款汇总',
    schema: {
      fields: [
        { code: 'dept', name: '部门', type: 'text' },
        { code: 'month', name: '月份', type: 'text' },
        { code: 'total', name: '合计', type: 'number' },
      ],
    },
  },
  {
    code: 'trigger_src',
    name: '外部拉取触发',
    schema: {
      fields: [
        { code: 'title', name: '标题', type: 'text', required: true },
        { code: 'target_id', name: '目标', type: 'text' },
      ],
    },
  },
  {
    code: 'trigger_ssrf',
    name: 'SSRF 触发',
    schema: {
      fields: [
        { code: 'title', name: '标题', type: 'text', required: true },
        { code: 'target_id', name: '目标', type: 'text' },
      ],
    },
  },
  {
    code: 'ext_sync',
    name: '外部同步目标',
    schema: {
      fields: [
        { code: 'title', name: '标题', type: 'text', required: true },
        { code: 'remote_value', name: '外部值', type: 'text' },
      ],
    },
  },
  {
    code: 'feedback',
    name: '供应商反馈',
    schema: {
      fields: [
        { code: 'title', name: '反馈标题', type: 'text', required: true },
        { code: 'contact', name: '联系电话', type: 'text' },
        { code: 'remark', name: '反馈内容', type: 'textarea' },
        { code: 'rating', name: '满意度', type: 'number' },
        { code: 'secret', name: '内部处理备注', type: 'text' },
      ],
    },
  },
  {
    code: 'visit',
    name: '拜访记录',
    schema: {
      fields: [
        { code: 'title', name: '标题', type: 'text', required: true },
        { code: 'visit_date', name: '拜访日期', type: 'date' },
      ],
    },
  },
  {
    code: 'lead',
    name: '销售线索',
    schema: {
      fields: [
        { code: 'title', name: '标题', type: 'text', required: true },
        { code: 'phone', name: '手机号', type: 'text' },
        { code: 'salary', name: '预算金额', type: 'number' },
        { code: 'note', name: '备注', type: 'text' },
      ],
    },
  },
];

describeWithDatabase('WP-31 动态数据范围/字段掩码/相对时间/公开表单/自动化高级动作', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let automation: AutomationService;
  let adminCookie = '';
  let adminCsrf = '';
  let tenantId = '';
  let adminId = '';
  let hqId = '';
  let localServer: http.Server | null = null;
  let localPort = 0;
  const originalAllowHosts = process.env.ATLAS_MCP_ALLOW_HOSTS;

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

  async function configChangeset(title: string, ops: unknown[], autoApply = true) {
    const response = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { title, autoApply, ops },
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = data<{
      autoApplied: boolean;
      changeset: { id: string; status: string; isHighRisk: boolean };
    }>(response);
    if (!body.autoApplied && autoApply) {
      const apply = await inject('POST', `/api/v1/config/changesets/${body.changeset.id}/apply`, {
        cookie: adminCookie,
        csrf: adminCsrf,
        payload: { confirmHighRisk: true },
      });
      expect(apply.statusCode, apply.body).toBe(200);
    }
    return body;
  }

  async function roleIds(): Promise<Map<string, string>> {
    const response = await inject('GET', '/api/v1/iam/roles', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(response.statusCode).toBe(200);
    const items = data<{ items: Array<{ id: string; code: string }> }>(response).items;
    return new Map(items.map((item) => [item.code, item.id]));
  }

  async function createUser(
    username: string,
    name: string,
    managerId: string | null,
    roleId?: string,
  ): Promise<string> {
    const response = await inject('POST', '/api/v1/org/users', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        username,
        name,
        password: PASSWORD,
        ...(roleId ? { roleIds: [roleId] } : {}),
        employments: [
          {
            orgUnitId: hqId,
            isPrimary: true,
            ...(managerId ? { managerId } : {}),
          },
        ],
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    const userId = data<{ id: string }>(response).id;
    await database
      .update(users)
      .set({ mustChangePassword: false })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)));
    return userId;
  }

  async function loginAs(username: string): Promise<{ cookie: string; csrf: string }> {
    const response = await inject('POST', '/api/v1/auth/login', {
      payload: { username, password: PASSWORD },
    });
    expect(response.statusCode, response.body).toBe(200);
    return { cookie: cookieHeader(response), csrf: cookieValue(response, 'atlas_csrf') ?? '' };
  }

  async function latestEvent(recordId: string, eventType: string) {
    const rows = await database
      .select()
      .from(domainEvents)
      .where(
        and(
          eq(domainEvents.tenantId, tenantId),
          eq(domainEvents.aggregateId, recordId),
          eq(domainEvents.eventType, eventType),
        ),
      )
      .orderBy(desc(domainEvents.createdAt))
      .limit(1);
    const row = rows[0];
    if (!row) throw new Error(`未找到事件 ${eventType} for ${recordId}`);
    return row;
  }

  async function createRecord(
    auth: { cookie: string; csrf: string },
    objectCode: string,
    payload: Record<string, unknown>,
  ): Promise<{ id: string; data: Record<string, unknown> }> {
    const response = await inject('POST', `/api/v1/records/${objectCode}`, {
      cookie: auth.cookie,
      csrf: auth.csrf,
      payload: { data: payload },
    });
    expect(response.statusCode, response.body).toBe(201);
    return data<{ id: string; data: Record<string, unknown> }>(response);
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    database = createDatabase(databaseUrl as string).db;
    await database.execute(sql`truncate table tenants cascade`);

    const server = http.createServer((req, res) => {
      if (req.url === '/lookup') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: { value: 'external-ok' } }));
        return;
      }
      res.statusCode = 404;
      res.end('not found');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    localServer = server;
    const address = server.address();
    localPort = typeof address === 'object' && address ? address.port : 0;
    process.env.ATLAS_MCP_ALLOW_HOSTS = '127.0.0.1';

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AesGcmService)
      .useValue(new AesGcmService('wp31-test-master-key-0123456789'))
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    automation = app.get(AutomationService);

    const bootstrap = await inject('POST', '/api/v1/system/bootstrap', {
      payload: {
        companyName: 'WP-31 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: PASSWORD,
      },
    });
    expect(bootstrap.statusCode, bootstrap.body).toBe(200);
    const login = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: PASSWORD },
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

    await configChangeset('创建总部组织', [
      { op: 'org.unit.create', code: 'HQ', name: '总部', typeCode: 'company' },
    ]);
    const tree = await inject('GET', '/api/v1/org/tree', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(tree.statusCode).toBe(200);
    hqId = findOrgId(data<{ items: Array<Record<string, unknown>> }>(tree).items, 'HQ') ?? '';
    expect(hqId).toBeTruthy();

    await configChangeset(
      '创建 WP-31 测试业务对象',
      OBJECTS.map((item) => ({
        op: 'object.create',
        code: item.code,
        name: item.name,
        schema: item.schema,
      })),
    );
  });

  afterAll(async () => {
    if (originalAllowHosts === undefined) delete process.env.ATLAS_MCP_ALLOW_HOSTS;
    else process.env.ATLAS_MCP_ALLOW_HOSTS = originalAllowHosts;
    if (localServer) await new Promise<void>((resolve) => localServer?.close(() => resolve()));
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('AUTO-ENH-T01：data.validate 写入前同步拦截返回 422 且不落库，合规单据正常写入', async () => {
    await configChangeset('配置预算前置校验', [
      {
        op: 'automation.upsert',
        code: 'po_budget_guard',
        name: '采购超预算拦截',
        triggerType: 'record.before_create',
        triggerConfig: { objectCode: 'po' },
        conditionAst: { op: 'gt', field: 'amount', value: 1000 },
        actions: [
          {
            type: 'data.validate',
            field: 'amount',
            message: '单笔金额超过预算上限 1000，禁止提交',
          },
        ],
        enabled: true,
      },
    ]);

    const blocked = await inject('POST', '/api/v1/records/po', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { data: { title: '超预算采购单', amount: 5000 } },
    });
    expect(blocked.statusCode).toBe(422);
    const error = blocked.json<{ error: { code: string; message: string; details?: Record<string, unknown> } }>().error;
    expect(error.code).toBe('META_VALIDATION_FAILED');
    expect(error.message).toContain('超过预算上限');
    expect(error.details).toMatchObject({ automationCode: 'po_budget_guard', field: 'amount' });
    const blockedCount = await database
      .select({ id: records.id })
      .from(records)
      .where(and(eq(records.tenantId, tenantId), eq(records.objectCode, 'po')));
    expect(blockedCount).toHaveLength(0);

    const allowed = await createRecord(
      { cookie: adminCookie, csrf: adminCsrf },
      'po',
      { title: '合规采购单', amount: 800 },
    );
    expect(allowed.id).toBeTruthy();
    const rows = await database
      .select({ id: records.id })
      .from(records)
      .where(and(eq(records.tenantId, tenantId), eq(records.objectCode, 'po')));
    expect(rows).toHaveLength(1);
  });

  it('AUTO-ENH-T02：record.aggregate 与 record.group_aggregate 通过行锁与 decimal.js 精确回写', async () => {
    await configChangeset('配置回款聚合动作', [
      {
        op: 'automation.upsert',
        code: 'payment_rollup',
        name: '回款聚合回写合同与部门汇总',
        triggerType: 'record.created',
        triggerConfig: { objectCode: 'payment' },
        actions: [
          {
            type: 'record.aggregate',
            sourceObject: 'payment',
            agg: 'sum',
            field: 'amount',
            filter: { contract_id: '{{trigger.data.contract_id}}' },
            targetObject: 'contract',
            match: { field: 'id', value: '{{trigger.data.contract_id}}' },
            targetField: 'paid',
          },
          {
            type: 'record.group_aggregate',
            sourceObject: 'payment',
            groupBy: ['dept', 'month'],
            agg: 'sum',
            field: 'amount',
            targetObject: 'dept_summary',
            valueField: 'total',
            createIfMissing: true,
          },
        ],
        enabled: true,
      },
    ]);
    const contract = await createRecord({ cookie: adminCookie, csrf: adminCsrf }, 'contract', {
      title: '年度框架合同',
      paid: 0,
    });
    const payment1 = await createRecord({ cookie: adminCookie, csrf: adminCsrf }, 'payment', {
      title: '回款一',
      contract_id: contract.id,
      amount: 100.25,
      dept: '研发部',
      month: '2026-12',
    });
    const payment2 = await createRecord({ cookie: adminCookie, csrf: adminCsrf }, 'payment', {
      title: '回款二',
      contract_id: contract.id,
      amount: 200.5,
      dept: '研发部',
      month: '2026-12',
    });
    const [event1, event2] = await Promise.all([
      latestEvent(payment1.id, 'record.created'),
      latestEvent(payment2.id, 'record.created'),
    ]);
    const [outcome1, outcome2] = await Promise.all([
      automation.handleEvent(event1),
      automation.handleEvent(event2),
    ]);
    const runErrors = await database
      .select({
        status: automationRuns.status,
        errorMessage: automationRuns.errorMessage,
        outputJson: automationRuns.outputJson,
      })
      .from(automationRuns)
      .where(eq(automationRuns.tenantId, tenantId));
    expect(outcome1.failed, JSON.stringify(runErrors)).toBe(0);
    expect(outcome2.failed).toBe(0);

    const detail = await inject('GET', `/api/v1/records/contract/${contract.id}`, {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(detail.statusCode).toBe(200);
    expect(String(data<{ data: Record<string, unknown> }>(detail).data.paid)).toBe('300.75');

    const summaries = await database
      .select()
      .from(records)
      .where(and(eq(records.tenantId, tenantId), eq(records.objectCode, 'dept_summary')));
    expect(summaries).toHaveLength(1);
    expect(String((summaries[0]?.data as Record<string, unknown>).total)).toBe('300.75');
    expect((summaries[0]?.data as Record<string, unknown>).dept).toBe('研发部');

    const histories = await database
      .select()
      .from(recordHistories)
      .where(eq(recordHistories.recordId, contract.id));
    expect(histories.some((row) => row.action === 'aggregate')).toBe(true);
  });

  it('AUTO-ENH-T03：webhook.fetch 拒绝内网 SSRF 地址，合法白名单响应按映射回写并记录日志', async () => {
    await configChangeset('配置 webhook.fetch 自动化', [
      {
        op: 'automation.upsert',
        code: 'webhook_blocked',
        name: '内网地址拉取应被拦截',
        triggerType: 'record.created',
        triggerConfig: { objectCode: 'trigger_ssrf' },
        actions: [
          {
            type: 'webhook.fetch',
            url: 'http://169.254.169.254/latest/meta-data',
            method: 'GET',
            targetObject: 'ext_sync',
            targetField: 'remote_value',
            recordId: '{{trigger.data.target_id}}',
          },
        ],
        enabled: true,
      },
      {
        op: 'automation.upsert',
        code: 'webhook_ok',
        name: '合法外部接口拉取回写',
        triggerType: 'record.created',
        triggerConfig: { objectCode: 'trigger_src' },
        actions: [
          {
            type: 'webhook.fetch',
            url: `http://127.0.0.1:${localPort}/lookup`,
            method: 'GET',
            responsePath: 'data',
            mapping: { remote_value: 'value' },
            targetObject: 'ext_sync',
            match: { field: 'id', value: '{{trigger.data.target_id}}' },
          },
        ],
        enabled: true,
      },
    ]);
    const target = await createRecord({ cookie: adminCookie, csrf: adminCsrf }, 'ext_sync', {
      title: '同步目标',
      remote_value: 'initial',
    });

    const blockedTrigger = await createRecord({ cookie: adminCookie, csrf: adminCsrf }, 'trigger_ssrf', {
      title: '触发 SSRF',
      target_id: target.id,
    });
    const blockedOutcome = await automation.handleEvent(
      await latestEvent(blockedTrigger.id, 'record.created'),
    );
    expect(blockedOutcome.failed).toBe(1);
    const blockedRuns = await database
      .select({ status: automationRuns.status, errorMessage: automationRuns.errorMessage })
      .from(automationRuns)
      .where(eq(automationRuns.tenantId, tenantId))
      .orderBy(desc(automationRuns.startedAt))
      .limit(5);
    expect(
      blockedRuns.some(
        (run) => run.status === 'failed' && (run.errorMessage ?? '').includes('MCP_OUTBOUND_BLOCKED'),
      ),
    ).toBe(true);
    const unchanged = await inject('GET', `/api/v1/records/ext_sync/${target.id}`, {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(data<{ data: Record<string, unknown> }>(unchanged).data.remote_value).toBe('initial');

    const okTrigger = await createRecord({ cookie: adminCookie, csrf: adminCsrf }, 'trigger_src', {
      title: '触发合法拉取',
      target_id: target.id,
    });
    const okOutcome = await automation.handleEvent(
      await latestEvent(okTrigger.id, 'record.created'),
    );
    expect(okOutcome.failed).toBe(0);
    const updated = await inject('GET', `/api/v1/records/ext_sync/${target.id}`, {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(data<{ data: Record<string, unknown> }>(updated).data.remote_value).toBe('external-ok');
    const okRuns = await database
      .select({ status: automationRuns.status, outputJson: automationRuns.outputJson })
      .from(automationRuns)
      .where(eq(automationRuns.tenantId, tenantId))
      .orderBy(desc(automationRuns.startedAt))
      .limit(5);
    expect(
      okRuns.some(
        (run) =>
          run.status === 'succeeded' &&
          JSON.stringify(run.outputJson ?? {}).includes('remote_value'),
      ),
    ).toBe(true);
  });

  it('META-ENH-T01：公开表单白名单/密码/上限/过期控制与免登提交', async () => {
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await configChangeset('发布供应商反馈公开表单', [
      {
        op: 'public_form.upsert',
        code: 'feedback_form',
        name: '供应商反馈表',
        objectCode: 'feedback',
        fields: ['title', 'contact', 'remark', 'rating'],
        enabled: true,
        description: '请供应商填写服务反馈',
        expiresAt: future,
        maxSubmissions: 5,
        rateLimitPerMinute: 20,
        submitMessage: '感谢您的反馈',
        password: 'form123',
      },
    ]);
    const adminDetail = await inject('GET', '/api/v1/meta/public-forms/feedback_form', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(adminDetail.statusCode).toBe(200);
    const formDetail = data<{
      shareKey: string;
      shareUrl: string;
      qrCodeDataUrl: string;
      passwordRequired: boolean;
      maxSubmissions: number;
    }>(adminDetail);
    expect(formDetail.passwordRequired).toBe(true);
    expect(formDetail.shareUrl).toContain(`/public-form/${formDetail.shareKey}`);
    expect(formDetail.qrCodeDataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(adminDetail.body).not.toContain('passwordHash');

    const publicConfig = await inject('GET', `/api/v1/public/forms/${formDetail.shareKey}`);
    expect(publicConfig.statusCode).toBe(200);
    const config = data<{
      name: string;
      passwordRequired: boolean;
      fields: Array<{ code: string }>;
    }>(publicConfig);
    expect(config.name).toBe('供应商反馈表');
    expect(config.passwordRequired).toBe(true);
    expect(config.fields.map((field) => field.code)).toEqual([
      'title',
      'contact',
      'remark',
      'rating',
    ]);

    const wrongPassword = await inject('POST', `/api/v1/public/forms/${formDetail.shareKey}/submit`, {
      payload: { password: 'wrong', data: { title: '错误口令' } },
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    expect(wrongPassword.statusCode).toBe(403);

    const injected = await inject('POST', `/api/v1/public/forms/${formDetail.shareKey}/submit`, {
      payload: {
        password: 'form123',
        data: { title: '注入测试', contact: '13800001111', secret: 'admin-only' },
      },
      headers: { 'x-forwarded-for': '203.0.113.11' },
    });
    expect(injected.statusCode).toBe(400);

    for (let index = 1; index <= 5; index += 1) {
      const submitted = await inject('POST', `/api/v1/public/forms/${formDetail.shareKey}/submit`, {
        payload: {
          password: 'form123',
          data: {
            title: `供应商反馈 ${index}`,
            contact: `1380000${String(index).padStart(4, '0')}`,
            remark: '服务响应及时',
            rating: index,
          },
        },
        headers: { 'x-forwarded-for': `203.0.113.${20 + index}` },
      });
      expect(submitted.statusCode, submitted.body).toBe(200);
      expect(data<{ recordId: string; message: string }>(submitted).message).toBe('感谢您的反馈');
    }

    const rows = await database
      .select()
      .from(records)
      .where(and(eq(records.tenantId, tenantId), eq(records.objectCode, 'feedback')));
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      const recordData = row.data as Record<string, unknown>;
      expect(recordData.secret).toBeUndefined();
      expect(recordData.title).toBeTruthy();
    }
    const formRows = await database
      .select()
      .from(publicForms)
      .where(and(eq(publicForms.tenantId, tenantId), eq(publicForms.code, 'feedback_form')));
    expect(formRows[0]?.submittedCount).toBe(5);

    const sixth = await inject('POST', `/api/v1/public/forms/${formDetail.shareKey}/submit`, {
      payload: { password: 'form123', data: { title: '第六次提交' } },
      headers: { 'x-forwarded-for': '203.0.113.40' },
    });
    expect(sixth.statusCode).toBe(410);

    await database
      .update(publicForms)
      .set({ expiresAt: new Date(Date.now() - 1000), maxSubmissions: null, submittedCount: 0 })
      .where(and(eq(publicForms.tenantId, tenantId), eq(publicForms.code, 'feedback_form')));
    const expired = await inject('GET', `/api/v1/public/forms/${formDetail.shareKey}`);
    expect(expired.statusCode).toBe(410);
  });

  it('META-ENH-T02：相对时间查询与个人/共享搜索方案权限隔离', async () => {
    const now = new Date();
    const day = 86_400_000;
    const currentMonth = now.toISOString().slice(0, 7);
    const previousMonthDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
    const previousMonth = previousMonthDate.toISOString().slice(0, 7);
    const seeded = [
      { title: '今天拜访', createdAt: new Date(now.getTime() - 1 * day), visitDate: `${currentMonth}-05` },
      { title: '五天前拜访', createdAt: new Date(now.getTime() - 5 * day), visitDate: `${currentMonth}-12` },
      { title: '十天前拜访', createdAt: new Date(now.getTime() - 10 * day), visitDate: `${previousMonth}-12` },
    ];
    for (const item of seeded) {
      await database.insert(records).values({
        id: randomUUID(),
        tenantId,
        objectCode: 'visit',
        title: item.title,
        data: { title: item.title, visit_date: item.visitDate },
        ownerUserId: adminId,
        ownerOrgId: hqId,
        createdBy: adminId,
        updatedBy: adminId,
        createdAt: item.createdAt,
        updatedAt: item.createdAt,
      });
    }

    const recent = await inject('POST', '/api/v1/records/visit/query', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        filterAst: { field: 'created_at', op: 'last_n_days', value: 7 },
        page: 1,
        pageSize: 20,
      },
    });
    expect(recent.statusCode, recent.body).toBe(200);
    expect(data<{ total: number }>(recent).total).toBe(2);

    const thisMonth = await inject('POST', '/api/v1/records/visit/query', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        filterAst: { field: 'visit_date', op: 'this_month' },
        page: 1,
        pageSize: 20,
      },
    });
    expect(thisMonth.statusCode, thisMonth.body).toBe(200);
    expect(data<{ total: number }>(thisMonth).total).toBe(2);

    const savePersonal = await inject('POST', '/api/v1/meta/objects/visit/search-schemes', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        code: 'admin_personal',
        name: '最近 7 天',
        shared: false,
        config: {
          filterAst: { field: 'created_at', op: 'last_n_days', value: 7 },
          sorts: [{ field: 'created_at', direction: 'desc' }],
        },
      },
    });
    expect(savePersonal.statusCode, savePersonal.body).toBe(200);
    expect(data<{ shared: boolean }>(savePersonal).shared).toBe(false);

    const saveShared = await inject('POST', '/api/v1/meta/objects/visit/search-schemes', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        code: 'team_recent',
        name: '团队最近 7 天',
        shared: true,
        config: {
          filterAst: { field: 'created_at', op: 'last_n_days', value: 7 },
          sorts: [{ field: 'created_at', direction: 'desc' }],
        },
      },
    });
    expect(saveShared.statusCode, saveShared.body).toBe(200);
    expect(data<{ shared: boolean }>(saveShared).shared).toBe(true);

    const invalidScheme = await inject('POST', '/api/v1/meta/objects/visit/search-schemes', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        name: '非法字段方案',
        shared: false,
        config: { filterAst: { field: 'no_such_field', op: 'eq', value: 1 } },
      },
    });
    expect(invalidScheme.statusCode).toBe(400);

    await configChangeset('创建访客角色并授权拜访只读', [
      { op: 'role.create', code: 'visit_viewer', name: '拜访只读角色' },
      {
        op: 'role.perm.set',
        roleCode: 'visit_viewer',
        grant: ['obj:visit:read'],
      },
      {
        op: 'role.data_scope.set',
        roleCode: 'visit_viewer',
        objectCode: 'visit',
        scopeType: 'dept',
      },
    ]);
    const roles = await roleIds();
    const viewerId = await createUser('viewer1', '访客一', null, roles.get('visit_viewer'));
    const viewer = await loginAs('viewer1');

    const viewerList = await inject('GET', '/api/v1/meta/objects/visit/search-schemes', {
      cookie: viewer.cookie,
      csrf: viewer.csrf,
    });
    expect(viewerList.statusCode, viewerList.body).toBe(200);
    const viewerCodes = data<{ items: Array<{ code: string }> }>(viewerList).items.map(
      (item) => item.code,
    );
    expect(viewerCodes).toContain('team_recent');
    expect(viewerCodes).not.toContain('admin_personal');

    const viewerPersonal = await inject('POST', '/api/v1/meta/objects/visit/search-schemes', {
      cookie: viewer.cookie,
      csrf: viewer.csrf,
      payload: {
        code: 'viewer_own',
        name: '我的本月拜访',
        shared: false,
        config: { filterAst: { field: 'visit_date', op: 'this_month' } },
      },
    });
    expect(viewerPersonal.statusCode, viewerPersonal.body).toBe(200);

    const viewerShareDenied = await inject('POST', '/api/v1/meta/objects/visit/search-schemes', {
      cookie: viewer.cookie,
      csrf: viewer.csrf,
      payload: {
        code: 'viewer_shared_denied',
        name: '试图共享',
        shared: true,
        config: { filterAst: { field: 'created_at', op: 'last_n_days', value: 7 } },
      },
    });
    expect(viewerShareDenied.statusCode).toBe(403);

    const queryByShared = await inject('POST', '/api/v1/records/visit/query', {
      cookie: viewer.cookie,
      csrf: viewer.csrf,
      payload: { viewCode: 'team_recent', page: 1, pageSize: 20 },
    });
    expect(queryByShared.statusCode, queryByShared.body).toBe(200);
    expect(data<{ total: number }>(queryByShared).total).toBe(2);

    const viewerListAfter = await inject('GET', '/api/v1/meta/objects/visit/search-schemes', {
      cookie: viewer.cookie,
      csrf: viewer.csrf,
    });
    const codesAfter = data<{ items: Array<{ code: string }> }>(viewerListAfter).items.map(
      (item) => item.code,
    );
    expect(codesAfter).toContain('viewer_own');
    expect(codesAfter).toContain('team_recent');
    expect(codesAfter).not.toContain('admin_personal');

    const deleteDenied = await inject(
      'DELETE',
      '/api/v1/meta/objects/visit/search-schemes/admin_personal',
      { cookie: viewer.cookie, csrf: viewer.csrf },
    );
    expect(deleteDenied.statusCode).toBe(403);
    const deleteOwn = await inject('DELETE', '/api/v1/meta/objects/visit/search-schemes/viewer_own', {
      cookie: viewer.cookie,
      csrf: viewer.csrf,
    });
    expect(deleteOwn.statusCode, deleteOwn.body).toBe(200);
    const viewerListFinal = await inject('GET', '/api/v1/meta/objects/visit/search-schemes', {
      cookie: viewer.cookie,
      csrf: viewer.csrf,
    });
    expect(
      data<{ items: Array<{ code: string }> }>(viewerListFinal).items.map((item) => item.code),
    ).not.toContain('viewer_own');
    expect(viewerId).toBeTruthy();
  });

  it('META-ENH-T03：direct_subordinate 仅见直属下级，普通角色列表/详情/导出统一掩码', async () => {
    await configChangeset('创建主管与掩码角色', [
      { op: 'role.create', code: 'direct_mgr', name: '直属主管' },
      { op: 'role.create', code: 'masked_clerk', name: '脱敏专员' },
      { op: 'role.perm.set', roleCode: 'direct_mgr', grant: ['obj:lead:read'] },
      { op: 'role.perm.set', roleCode: 'masked_clerk', grant: ['obj:lead:read', 'obj:lead:export'] },
      {
        op: 'role.data_scope.set',
        roleCode: 'direct_mgr',
        objectCode: 'lead',
        scopeType: 'direct_subordinate',
      },
      {
        op: 'role.data_scope.set',
        roleCode: 'masked_clerk',
        objectCode: 'lead',
        scopeType: 'dept',
      },
      {
        op: 'role.field_perm.set',
        roleCode: 'masked_clerk',
        objectCode: 'lead',
        fieldCode: 'phone',
        access: 'masked',
      },
      {
        op: 'role.field_perm.set',
        roleCode: 'masked_clerk',
        objectCode: 'lead',
        fieldCode: 'salary',
        access: 'masked',
      },
    ]);
    const roles = await roleIds();
    const mgrId = await createUser('mgr1', '销售主管', null, roles.get('direct_mgr'));
    const sub1Id = await createUser('sub1', '直属下属', mgrId);
    const sub2Id = await createUser('sub2', '间接下属', sub1Id);
    const outId = await createUser('outsider', '其他员工', null);
    await createUser('clerk1', '脱敏专员', null, roles.get('masked_clerk'));

    const leadIds: Record<string, string> = {};
    for (const [key, ownerId, title] of [
      ['direct', sub1Id, '直属下级线索'],
      ['indirect', sub2Id, '间接下属线索'],
      ['other', outId, '其他员工线索'],
    ] as const) {
      const id = randomUUID();
      leadIds[key] = id;
      await database.insert(records).values({
        id,
        tenantId,
        objectCode: 'lead',
        title,
        data: { title, phone: '13812341234', salary: 12000, note: '内部备注' },
        ownerUserId: ownerId,
        ownerOrgId: hqId,
        createdBy: ownerId,
        updatedBy: ownerId,
      });
    }

    const manager = await loginAs('mgr1');
    const mgrQuery = await inject('POST', '/api/v1/records/lead/query', {
      cookie: manager.cookie,
      csrf: manager.csrf,
      payload: { page: 1, pageSize: 20 },
    });
    expect(mgrQuery.statusCode, mgrQuery.body).toBe(200);
    const mgrItems = data<{ items: Array<{ id: string }>; total: number }>(mgrQuery);
    expect(mgrItems.total).toBe(1);
    expect(mgrItems.items.map((item) => item.id)).toEqual([leadIds.direct]);
    const deniedDetail = await inject('GET', `/api/v1/records/lead/${leadIds.indirect}`, {
      cookie: manager.cookie,
      csrf: manager.csrf,
    });
    expect([403, 404]).toContain(deniedDetail.statusCode);

    const clerk = await loginAs('clerk1');
    const clerkQuery = await inject('POST', '/api/v1/records/lead/query', {
      cookie: clerk.cookie,
      csrf: clerk.csrf,
      payload: { page: 1, pageSize: 20 },
    });
    expect(clerkQuery.statusCode, clerkQuery.body).toBe(200);
    const clerkList = data<{
      items: Array<{ id: string; data: Record<string, unknown> }>;
      total: number;
    }>(clerkQuery);
    expect(clerkList.total).toBe(3);
    for (const item of clerkList.items) {
      expect(item.data.phone).toBe('138****1234');
      expect(item.data.salary).toBe('****');
      expect(item.data.note).toBe('内部备注');
    }

    const detail = await inject('GET', `/api/v1/records/lead/${leadIds.direct}`, {
      cookie: clerk.cookie,
      csrf: clerk.csrf,
    });
    expect(detail.statusCode).toBe(200);
    const detailData = data<{ data: Record<string, unknown> }>(detail);
    expect(detailData.data.phone).toBe('138****1234');
    expect(detailData.data.salary).toBe('****');
    expect(JSON.stringify(detailData.data)).not.toContain('13812341234');

    const histories = await inject('GET', `/api/v1/records/lead/${leadIds.direct}/histories`, {
      cookie: clerk.cookie,
      csrf: clerk.csrf,
    });
    expect(histories.statusCode).toBe(200);
    expect(histories.body).not.toContain('13812341234');

    const exportTask = await inject('POST', '/api/v1/records/lead/export', {
      cookie: clerk.cookie,
      csrf: clerk.csrf,
      payload: { limit: 100 },
    });
    expect(exportTask.statusCode, exportTask.body).toBe(200);
    const taskId = data<{ taskId: string }>(exportTask).taskId;
    const download = await inject('GET', `/api/v1/records/exports/${taskId}`, {
      cookie: clerk.cookie,
      csrf: clerk.csrf,
    });
    expect(download.statusCode).toBe(200);
    const buffer = download.rawPayload ?? Buffer.from(download.body, 'binary');
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ''];
    const sheetRows = sheet ? (XLSX.utils.sheet_to_json(sheet, { header: 1 }) as unknown[][]) : [];
    const flat = sheetRows.flat().map((cell) => String(cell ?? ''));
    expect(flat).toContain('138****1234');
    expect(flat).toContain('****');
    expect(flat.join('|')).not.toContain('13812341234');
  });
});