import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { AesGcmService } from '../src/common/security/aes-gcm.service';
import { users } from '../src/common/db/schema/auth';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

interface InjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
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

const OBJECT_CODE = 'report_probe';
const PERF_OBJECT_CODE = 'report_perf';
const OBJECT_SCHEMA = {
  primaryField: 'title',
  titleTemplate: '{title}',
  fields: [
    { code: 'title', name: '标题', type: 'text', required: true },
    {
      code: 'stage',
      name: '阶段',
      type: 'select',
      config: {
        options: [
          { value: 'A', label: 'A 阶段' },
          { value: 'B', label: 'B 阶段' },
        ],
      },
    },
    { code: 'amount', name: '金额', type: 'number', config: { precision: 2 } },
    { code: 'biz_date', name: '业务日期', type: 'date' },
    { code: 'line', name: '产线', type: 'text' },
  ],
  layout: {
    groups: [
      {
        id: 'g_basic',
        title: '基本信息',
        columns: 2,
        items: ['title', 'stage', 'amount', 'biz_date', 'line'],
      },
    ],
  },
};

const PERF_SCHEMA = {
  primaryField: 'title',
  titleTemplate: '{title}',
  fields: [
    { code: 'title', name: '标题', type: 'text', required: true },
    { code: 'line', name: '产线', type: 'text' },
    { code: 'amount', name: '产量', type: 'number' },
  ],
  layout: {
    groups: [{ id: 'g_basic', title: '基本信息', columns: 2, items: ['title', 'line', 'amount'] }],
  },
};

describeWithDatabase('WP-13 报表与看板引擎', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let adminCookie = '';
  let adminCsrf = '';
  let managerCookie = '';
  let managerCsrf = '';
  let tenantId = '';
  let adminId = '';
  let managerId = '';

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

  async function changeset(title: string, ops: unknown[]) {
    return inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { title, autoApply: true, ops },
    });
  }

  async function reportQuery(payload: unknown, cookie = managerCookie, csrf = managerCsrf) {
    return inject('POST', '/api/v1/reports/query', {
      cookie,
      csrf,
      payload,
    });
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    database = createDatabase(databaseUrl).db;
    await database.execute(sql`truncate table tenants cascade`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AesGcmService)
      .useValue(new AesGcmService('wp13-test-master-key-0123456789'))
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
        companyName: 'WP-13 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: 'Atlas-WP13-Password-123',
      },
    });
    expect(bootstrap.statusCode).toBe(200);
    const login = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas-WP13-Password-123' },
    });
    expect(login.statusCode).toBe(200);
    adminCookie = cookieHeader(login);
    adminCsrf = cookieValue(login, 'atlas_csrf') ?? '';

    const adminRows = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'admin'))
      .limit(1);
    adminId = adminRows[0]?.id ?? '';
    tenantId = adminRows[0]?.tenantId ?? '';
    expect(adminId).toBeTruthy();
    expect(tenantId).toBeTruthy();

    const org = await changeset('创建报表测试组织', [
      { op: 'org.unit.create', code: 'RPT_HQ', name: '报表总部', typeCode: 'company' },
    ]);
    expect(org.statusCode).toBe(201);
    const tree = await inject('GET', '/api/v1/org/tree', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    const hqId = data<{ items: Array<{ id: string }> }>(tree).items[0]?.id ?? '';
    expect(hqId).toBeTruthy();

    const createManager = await inject('POST', '/api/v1/org/users', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        username: 'manager13',
        name: '报表主管',
        password: 'Atlas-WP13-Manager-123',
        employments: [{ orgUnitId: hqId, isPrimary: true }],
      },
    });
    expect(createManager.statusCode).toBe(201);
    managerId = data<{ id: string }>(createManager).id;
    await database
      .update(users)
      .set({ mustChangePassword: false })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, managerId)));

    const rolesResponse = await inject('GET', '/api/v1/iam/roles', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    const managerRoleId =
      data<{ items: Array<{ id: string; code: string }> }>(rolesResponse).items.find(
        (role) => role.code === 'manager',
      )?.id ?? '';
    expect(managerRoleId).toBeTruthy();
    const assign = await inject('POST', `/api/v1/iam/roles/${managerRoleId}/assignments`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { subjectType: 'user', subjectId: managerId },
    });
    expect(assign.statusCode).toBe(200);

    const managerLogin = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'manager13', password: 'Atlas-WP13-Manager-123' },
    });
    expect(managerLogin.statusCode).toBe(200);
    managerCookie = cookieHeader(managerLogin);
    managerCsrf = cookieValue(managerLogin, 'atlas_csrf') ?? '';

    const object = await changeset('创建报表测试对象', [
      { op: 'object.create', code: OBJECT_CODE, name: '报表测试对象', schema: OBJECT_SCHEMA },
      { op: 'object.create', code: PERF_OBJECT_CODE, name: '报表性能对象', schema: PERF_SCHEMA },
    ]);
    expect(object.statusCode).toBe(201);

    const permission = await changeset('授予主管报表对象读取权限', [
      { op: 'role.perm.set', roleCode: 'manager', grant: [`obj:${OBJECT_CODE}:read`] },
    ]);
    expect(permission.statusCode).toBe(201);

    const dashboards = await changeset('创建报表测试看板', [
      {
        op: 'dashboard.upsert',
        code: 'rpt_all',
        name: '全员看板',
        layout: { version: 1, components: [] },
      },
      {
        op: 'dashboard.upsert',
        code: 'rpt_manager',
        name: '主管看板',
        roleCodes: ['manager'],
        layout: { version: 1, components: [] },
      },
      {
        op: 'dashboard.upsert',
        code: 'rpt_staff',
        name: '员工看板',
        roleCodes: ['staff'],
        layout: { version: 1, components: [] },
      },
    ]);
    expect(dashboards.statusCode).toBe(201);

    const insertRecord = async (
      ownerId: string,
      title: string,
      stage: string,
      amount: number,
      bizDate: string,
      createdAt: string,
    ) =>
      database.execute(sql`
        INSERT INTO records
          (tenant_id, object_code, title, data, owner_user_id, created_by, updated_by, created_at)
        VALUES
          (${tenantId}, ${OBJECT_CODE}, ${title},
           ${JSON.stringify({ title, stage, amount, biz_date: bizDate })}::jsonb,
           ${ownerId}, ${ownerId}, ${ownerId}, ${createdAt}::timestamptz)
      `);

    await insertRecord(managerId, '主管-A-1', 'A', 10, '2026-12-01', '2026-12-01T01:00:00Z');
    await insertRecord(managerId, '主管-A-2', 'A', 20, '2026-12-02', '2026-12-02T01:00:00Z');
    await insertRecord(managerId, '主管-B-1', 'B', 5, '2026-11-15', '2026-11-15T01:00:00Z');
    await insertRecord(adminId, '管理员-B-2', 'B', 100, '2026-12-03', '2026-12-03T01:00:00Z');
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('RPT-T01 看板列表按角色可见性与详情读取', async () => {
    const managerList = await inject('GET', '/api/v1/reports/dashboards', {
      cookie: managerCookie,
      csrf: managerCsrf,
    });
    expect(managerList.statusCode).toBe(200);
    const managerCodes = data<{ items: Array<{ code: string; roleCodes: string[] }> }>(
      managerList,
    ).items.map((item) => item.code);
    expect(managerCodes).toContain('rpt_all');
    expect(managerCodes).toContain('rpt_manager');
    expect(managerCodes).not.toContain('rpt_staff');

    const deniedDetail = await inject('GET', '/api/v1/reports/dashboards/rpt_staff', {
      cookie: managerCookie,
      csrf: managerCsrf,
    });
    expect(deniedDetail.statusCode).toBe(404);

    const managerDetail = await inject('GET', '/api/v1/reports/dashboards/rpt_manager', {
      cookie: managerCookie,
      csrf: managerCsrf,
    });
    expect(managerDetail.statusCode).toBe(200);
    expect(data<{ code: string; roleCodes: string[] }>(managerDetail)).toMatchObject({
      code: 'rpt_manager',
      roleCodes: ['manager'],
    });

    const adminList = await inject('GET', '/api/v1/reports/dashboards', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(adminList.statusCode).toBe(200);
    expect(data<{ items: unknown[] }>(adminList).items).toHaveLength(3);
  });

  it('RPT-T02 分组聚合、数值指标与数据范围强制拼接', async () => {
    const payload = {
      objectCode: OBJECT_CODE,
      dimensions: [{ field: 'stage' }],
      metrics: [{ op: 'count' }, { op: 'sum', field: 'amount' }],
    };

    const manager = await reportQuery(payload);
    expect(manager.statusCode).toBe(200);
    const managerResult = data<{
      rows: Array<Record<string, unknown>>;
      columns: Array<{ key: string }>;
      elapsedMs: number;
    }>(manager);
    expect(managerResult.rows).toEqual([
      { stage: 'A', count: 2, sum_amount: 30 },
      { stage: 'B', count: 1, sum_amount: 5 },
    ]);
    expect(managerResult.columns.map((column) => column.key)).toEqual([
      'stage',
      'count',
      'sum_amount',
    ]);
    expect(managerResult.elapsedMs).toBeGreaterThanOrEqual(0);

    const admin = await reportQuery(payload, adminCookie, adminCsrf);
    expect(admin.statusCode).toBe(200);
    expect(data<{ rows: Array<Record<string, unknown>> }>(admin).rows).toEqual([
      { stage: 'A', count: 2, sum_amount: 30 },
      { stage: 'B', count: 2, sum_amount: 105 },
    ]);
  });

  it('RPT-T03 时间维度、日期范围与条件筛选', async () => {
    const monthly = await reportQuery({
      objectCode: OBJECT_CODE,
      dimensions: [{ field: 'biz_date', bucket: 'month' }],
      metrics: [{ op: 'count' }, { op: 'sum', field: 'amount' }],
    });
    expect(monthly.statusCode).toBe(200);
    expect(data<{ rows: Array<Record<string, unknown>> }>(monthly).rows).toEqual([
      { biz_date_month: '2026-11', count: 1, sum_amount: 5 },
      { biz_date_month: '2026-12', count: 2, sum_amount: 30 },
    ]);

    const ranged = await reportQuery({
      objectCode: OBJECT_CODE,
      dimensions: [{ field: 'stage' }],
      metrics: [{ op: 'count' }, { op: 'sum', field: 'amount' }],
      dateRange: { field: 'biz_date', from: '2026-12-01', to: '2026-12-02' },
    });
    expect(ranged.statusCode).toBe(200);
    expect(data<{ rows: Array<Record<string, unknown>> }>(ranged).rows).toEqual([
      { stage: 'A', count: 2, sum_amount: 30 },
    ]);

    const filtered = await reportQuery({
      objectCode: OBJECT_CODE,
      dimensions: [{ field: 'stage' }],
      metrics: [{ op: 'count' }],
      filterAst: { field: 'stage', op: 'eq', value: 'B' },
    });
    expect(filtered.statusCode).toBe(200);
    expect(data<{ rows: Array<Record<string, unknown>> }>(filtered).rows).toEqual([
      { stage: 'B', count: 1 },
    ]);
  });

  it('RPT-T04 字段权限与参数校验', async () => {
    const hidden = await changeset('隐藏主管的金额字段', [
      {
        op: 'role.field_perm.set',
        roleCode: 'manager',
        objectCode: OBJECT_CODE,
        fieldCode: 'amount',
        access: 'hidden',
      },
    ]);
    expect(hidden.statusCode).toBe(201);

    const metric = await reportQuery({
      objectCode: OBJECT_CODE,
      dimensions: [{ field: 'stage' }],
      metrics: [{ op: 'sum', field: 'amount' }],
    });
    expect(metric.statusCode).toBe(403);

    const filter = await reportQuery({
      objectCode: OBJECT_CODE,
      dimensions: [{ field: 'stage' }],
      metrics: [{ op: 'count' }],
      filterAst: { field: 'amount', op: 'gt', value: 0 },
    });
    expect(filter.statusCode).toBe(400);

    const badBucket = await reportQuery({
      objectCode: OBJECT_CODE,
      dimensions: [{ field: 'stage', bucket: 'month' }],
      metrics: [{ op: 'count' }],
    });
    expect(badBucket.statusCode).toBe(400);

    const badDate = await reportQuery({
      objectCode: OBJECT_CODE,
      dimensions: [],
      metrics: [{ op: 'count' }],
      dateRange: { field: 'biz_date', from: '2026-12-02', to: '2026-12-01' },
    });
    expect(badDate.statusCode).toBe(400);
  });

  it('RPT-T05 10 万条记录看板聚合 P95 < 1000ms', async () => {
    await database.execute(sql`
      INSERT INTO records
        (tenant_id, object_code, title, data, owner_user_id, created_by, updated_by, created_at)
      SELECT
        ${tenantId},
        ${PERF_OBJECT_CODE},
        '性能记录-' || i,
        jsonb_build_object(
          'title', '性能记录-' || i,
          'line', 'L' || (i % 8),
          'amount', i % 100
        ),
        ${adminId},
        ${adminId},
        ${adminId},
        '2026-12-08T00:00:00Z'::timestamptz - ((i % 30) || ' days')::interval
      FROM generate_series(1, 100000) AS i
    `);

    const payload = {
      objectCode: PERF_OBJECT_CODE,
      dimensions: [{ field: 'line' }],
      metrics: [{ op: 'count' }, { op: 'sum', field: 'amount' }],
      dateRange: { field: 'created_at', from: '2026-11-09', to: '2026-12-08' },
    };

    for (let index = 0; index < 3; index += 1) {
      const warmup = await reportQuery(payload, adminCookie, adminCsrf);
      expect(warmup.statusCode).toBe(200);
    }

    const samples: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      const started = Date.now();
      const response = await reportQuery(payload, adminCookie, adminCsrf);
      samples.push(Date.now() - started);
      expect(response.statusCode).toBe(200);
      const result = data<{ rows: Array<Record<string, unknown>>; rowCount: number }>(response);
      expect(result.rowCount).toBe(8);
    }

    samples.sort((left, right) => left - right);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY;
    expect(p95).toBeLessThan(1000);
  }, 120_000);
});
