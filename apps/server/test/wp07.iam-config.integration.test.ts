import { createHmac, randomUUID } from 'node:crypto';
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
import { records } from '../src/common/db/schema/meta';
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

function sign(key: string, timestamp: string, nonce: string, method: string, path: string): string {
  return createHmac('sha256', key)
    .update(`${timestamp}\n${nonce}\n${method}\n${path}`, 'utf8')
    .digest('hex');
}

describeWithDatabase('WP-07 权限、变更集与开放接口', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let adminCookie = '';
  let adminCsrf = '';
  let staffCookie = '';
  let staffCsrf = '';
  let tenantId = '';
  let staffId = '';
  let hqId = '';
  let staffRoleId = '';
  let configVersion = 1;
  const adminPassword = 'Atlas12345';
  const staffPassword = 'Staff12345';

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

  async function latestVersion(): Promise<number> {
    const response = await inject('GET', '/api/v1/config/versions', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(response.statusCode).toBe(200);
    const versions = data<{ items: Array<{ version: number }> }>(response).items;
    return versions[0]?.version ?? configVersion;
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
      .useValue(new AesGcmService('wp07-test-master-key-0123456789'))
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
        companyName: 'WP-07 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword,
      },
    });
    expect(bootstrap.statusCode).toBe(200);
    const login = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: adminPassword },
    });
    expect(login.statusCode).toBe(200);
    adminCookie = cookieHeader(login);
    adminCsrf = cookieValue(login, 'atlas_csrf') ?? '';

    const rows = await database
      .select({ id: sql<string>`id`, tenantId: sql<string>`tenant_id` })
      .from(users)
      .where(eq(users.username, 'admin'))
      .limit(1);
    tenantId = rows[0]?.tenantId ?? '';

    const rolesResponse = await inject('GET', '/api/v1/iam/roles', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(rolesResponse.statusCode).toBe(200);
    const roles = data<{ items: Array<{ id: string; code: string }> }>(rolesResponse).items;
    expect(roles.map((role) => role.code).sort()).toEqual([
      'config_admin',
      'manager',
      'staff',
      'super_admin',
      'team_leader',
    ]);
    staffRoleId = roles.find((role) => role.code === 'staff')?.id ?? '';

    const createOrg = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '创建总部组织',
        autoApply: true,
        ops: [{ op: 'org.unit.create', code: 'HQ', name: '总部', typeCode: 'company' }],
      },
    });
    expect(createOrg.statusCode).toBe(201);
    expect(data<{ autoApplied: boolean }>(createOrg).autoApplied).toBe(true);
    const tree = await inject('GET', '/api/v1/org/tree', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    const treeData = data<{ items: Array<{ id: string }> }>(tree);
    hqId = treeData.items[0]?.id ?? '';
    expect(hqId).toBeTruthy();

    const createStaff = await inject('POST', '/api/v1/org/users', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        username: 'staff1',
        name: '员工一',
        password: staffPassword,
        employments: [{ orgUnitId: hqId, isPrimary: true }],
      },
    });
    expect(createStaff.statusCode).toBe(201);
    staffId = data<{ id: string }>(createStaff).id;
    await database
      .update(users)
      .set({ mustChangePassword: false })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, staffId)));

    const assign = await inject('POST', `/api/v1/iam/roles/${staffRoleId}/assignments`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { subjectType: 'org_unit', subjectId: hqId, includeSubOrg: true },
    });
    expect(assign.statusCode).toBe(200);

    const staffLogin = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'staff1', password: staffPassword },
    });
    expect(staffLogin.statusCode).toBe(200);
    staffCookie = cookieHeader(staffLogin);
    staffCsrf = cookieValue(staffLogin, 'atlas_csrf') ?? '';
    const me = await inject('GET', '/api/v1/me', { cookie: staffCookie });
    expect(me.statusCode).toBe(200);
    expect(data<{ permissions: string[] }>(me).permissions).toContain('org:tree:read');
    expect(data<{ dataScope: string }>(me).dataScope).toBe('self');

    configVersion = await latestVersion();
    expect(configVersion).toBeGreaterThanOrEqual(2);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('创建业务对象、授予权限并通过权限解释验证组织数据范围', async () => {
    const createObject = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '创建采购申请对象',
        autoApply: true,
        ops: [
          {
            op: 'object.create',
            code: 'pr',
            name: '采购申请',
            schema: {
              fields: [
                { code: 'title', name: '标题', type: 'text' },
                { code: 'amount', name: '金额', type: 'number' },
              ],
            },
          },
        ],
      },
    });
    expect(createObject.statusCode).toBe(201);
    expect(data<{ autoApplied: boolean }>(createObject).autoApplied).toBe(true);

    const grant = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '授予采购查看权限',
        autoApply: true,
        ops: [{ op: 'role.perm.set', roleCode: 'staff', grant: ['obj:pr:read'] }],
      },
    });
    expect(grant.statusCode).toBe(201);

    const scope = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '设置员工组织数据范围',
        autoApply: true,
        ops: [
          {
            op: 'role.data_scope.set',
            roleCode: 'staff',
            objectCode: 'pr',
            scopeType: 'dept',
          },
        ],
      },
    });
    expect(scope.statusCode).toBe(201);

    const recordId = randomUUID();
    await database.insert(records).values({
      id: recordId,
      tenantId,
      objectCode: 'pr',
      title: '测试采购单',
      data: { title: '测试采购单', amount: 12 },
      ownerUserId: staffId,
      ownerOrgId: hqId,
      createdBy: staffId,
      updatedBy: staffId,
    });

    const explain = await inject('POST', '/api/v1/iam/explain', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { userId: staffId, objectCode: 'pr', recordId, action: 'read' },
    });
    expect(explain.statusCode).toBe(200);
    const result = data<{
      permission: { allowed: boolean };
      dataScope: { recordMatch: { matched: boolean } | null; scopes: unknown[] };
    }>(explain);
    expect(result.permission.allowed).toBe(true);
    expect(result.dataScope.recordMatch?.matched).toBe(true);
    expect(result.dataScope.scopes.length).toBeGreaterThan(0);
  });

  it('字段类型变更检测不兼容历史数据并拒绝发布', async () => {
    const addField = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '新增采购备注字段',
        autoApply: true,
        ops: [
          {
            op: 'field.add',
            objectCode: 'pr',
            field: { code: 'remark', name: '备注', type: 'text' },
          },
        ],
      },
    });
    expect(addField.statusCode).toBe(201);
    expect(data<{ autoApplied: boolean }>(addField).autoApplied).toBe(true);

    await database.insert(records).values({
      id: randomUUID(),
      tenantId,
      objectCode: 'pr',
      title: '含中文备注记录',
      data: { title: '含中文备注记录', remark: '加急采购' },
      ownerUserId: staffId,
      ownerOrgId: hqId,
      createdBy: staffId,
      updatedBy: staffId,
    });

    const convert = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '将备注改为数字',
        ops: [
          {
            op: 'field.update',
            objectCode: 'pr',
            fieldCode: 'remark',
            patch: { type: 'number' },
          },
        ],
      },
    });
    expect(convert.statusCode).toBe(400);
    const error = convert.json<{
      error: {
        code: string;
        details?: { issues?: Array<{ details?: { incompatibleCount?: number } }> };
      };
    }>().error;
    expect(error.code).toBe('CFG_VALIDATION_FAILED');
    expect(error.details?.issues?.[0]?.details?.incompatibleCount).toBe(1);
  });

  it('隐藏字段为高风险操作，确认后发布并可撤回恢复历史字段与数据', async () => {
    const addField = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '新增采购单价字段',
        autoApply: true,
        ops: [
          {
            op: 'field.add',
            objectCode: 'pr',
            field: { code: 'cost', name: '采购单价', type: 'number' },
          },
        ],
      },
    });
    expect(addField.statusCode).toBe(201);
    expect(data<{ autoApplied: boolean }>(addField).autoApplied).toBe(true);

    const recordId = randomUUID();
    await database.insert(records).values({
      id: recordId,
      tenantId,
      objectCode: 'pr',
      title: '含单价记录',
      data: { title: '含单价记录', cost: 99 },
      ownerUserId: staffId,
      ownerOrgId: hqId,
      createdBy: staffId,
      updatedBy: staffId,
    });

    const beforeHideVersion = await latestVersion();
    const hide = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '隐藏采购单价字段',
        autoApply: true,
        ops: [{ op: 'field.hide', objectCode: 'pr', fieldCode: 'cost' }],
      },
    });
    expect(hide.statusCode).toBe(201);
    const hideData = data<{
      autoApplied: boolean;
      changeset: { id: string; status: string; isHighRisk: boolean };
    }>(hide);
    expect(hideData.autoApplied).toBe(false);
    expect(hideData.changeset.status).toBe('validated');
    expect(hideData.changeset.isHighRisk).toBe(true);

    const applyHide = await inject(
      'POST',
      `/api/v1/config/changesets/${hideData.changeset.id}/apply`,
      {
        cookie: adminCookie,
        csrf: adminCsrf,
        payload: { confirmHighRisk: true },
      },
    );
    expect(applyHide.statusCode).toBe(200);
    const hiddenVersion = await latestVersion();

    const schemaAfterHide = await database.execute(sql`
      select schema_json from object_defs where tenant_id = ${tenantId} and code = 'pr'
    `);
    const hiddenFields = (
      schemaAfterHide.rows[0]?.schema_json as { fields: Array<Record<string, unknown>> }
    ).fields;
    expect(hiddenFields.find((field) => field.code === 'cost')?.status).toBe('hidden');

    const rollback = await inject('POST', `/api/v1/config/versions/${beforeHideVersion}/rollback`, {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(rollback.statusCode).toBe(201);
    const rollbackData = data<{ changeset: { id: string; source: string; status: string } }>(
      rollback,
    );
    expect(rollbackData.changeset.source).toBe('rollback');
    expect(rollbackData.changeset.status).toBe('validated');
    const applyRollback = await inject(
      'POST',
      `/api/v1/config/changesets/${rollbackData.changeset.id}/apply`,
      {
        cookie: adminCookie,
        csrf: adminCsrf,
        payload: { confirmHighRisk: true },
      },
    );
    expect(applyRollback.statusCode).toBe(200);
    expect(await latestVersion()).toBeGreaterThan(hiddenVersion);

    const schemaAfterRollback = await database.execute(sql`
      select schema_json from object_defs where tenant_id = ${tenantId} and code = 'pr'
    `);
    const restoredFields = (
      schemaAfterRollback.rows[0]?.schema_json as { fields: Array<Record<string, unknown>> }
    ).fields;
    expect(restoredFields.find((field) => field.code === 'cost')?.status).toBe('active');
    const recordRows = await database
      .select({ data: records.data })
      .from(records)
      .where(and(eq(records.tenantId, tenantId), eq(records.id, recordId)))
      .limit(1);
    expect(recordRows[0]?.data.cost).toBe(99);
  });

  it('版本冲突返回 409 CFG_VERSION_CONFLICT', async () => {
    const current = await latestVersion();
    const stale = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '基于旧版本提交',
        baseVersion: Math.max(1, current - 1),
        ops: [{ op: 'grade.upsert', code: 'G7', name: '高级', level: 7 }],
      },
    });
    expect(stale.statusCode).toBe(201);
    const changesetId = data<{ changeset: { id: string } }>(stale).changeset.id;
    const apply = await inject('POST', `/api/v1/config/changesets/${changesetId}/apply`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {},
    });
    expect(apply.statusCode).toBe(409);
    expect(apply.json<{ error: { code: string } }>().error.code).toBe('CFG_VERSION_CONFLICT');
  });

  it('开放接口 API Key 强制 source=api 且忽略 autoApply', async () => {
    const createKey = await inject('POST', '/api/v1/system/api-keys', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        name: '测试 OpenAPI Key',
        roleCodes: ['config_admin'],
        allowedScopes: ['changesets:propose'],
      },
    });
    expect(createKey.statusCode).toBe(201);
    const keyData = data<{ keyId: string; secret: string }>(createKey);
    expect(keyData.keyId).toMatch(/^ak_live_/);

    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomUUID();
    const path = '/api/v1/open/changesets';
    const body = {
      title: '外部系统提交配置',
      autoApply: true,
      ops: [{ op: 'grade.upsert', code: 'G8', name: '专家', level: 8 }],
    };
    const open = await inject('POST', path, {
      payload: body,
      headers: {
        'x-api-key': keyData.keyId,
        'x-signature': sign(keyData.secret, timestamp, nonce, 'POST', path),
        'x-timestamp': timestamp,
        'x-nonce': nonce,
      },
    });
    expect(open.statusCode).toBe(200);
    const openData = data<{
      autoApplied: boolean;
      changeset: { source: string; status: string };
    }>(open);
    expect(openData.autoApplied).toBe(false);
    expect(openData.changeset.source).toBe('api');
    expect(openData.changeset.status).toBe('validated');

    const invalid = await inject('POST', path, {
      payload: {
        title: '错误签名',
        ops: [{ op: 'grade.upsert', code: 'G9', name: '错误', level: 9 }],
      },
      headers: {
        'x-api-key': keyData.keyId,
        'x-signature': 'not-a-signature',
        'x-timestamp': timestamp,
        'x-nonce': randomUUID(),
      },
    });
    expect(invalid.statusCode).toBe(401);
  });
});
