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
import { objectDefs } from '../src/common/db/schema/meta';
import { flowDefs } from '../src/common/db/schema/flow';
import { installedTemplates } from '../src/common/db/schema/report';
import { orgUnits } from '../src/common/db/schema/org';
import { dashboards } from '../src/common/db/schema/report';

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

describeWithDatabase('WP-14 业务模板安装、升级与卸载', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let adminCookie = '';
  let adminCsrf = '';
  let tenantId = '';

  async function inject(
    method: 'GET' | 'POST',
    url: string,
    options: {
      payload?: unknown;
      cookie?: string;
      csrf?: string;
    } = {},
  ): Promise<InjectResponse> {
    const headers: Record<string, string> = {};
    if (options.cookie) headers.cookie = options.cookie;
    if (options.csrf && method !== 'GET') headers['x-csrf-token'] = options.csrf;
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

  async function install(code: string, params: Record<string, unknown> = {}) {
    return inject('POST', `/api/v1/templates/${code}/install`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { params },
    });
  }

  async function apply(changesetId: string) {
    return inject('POST', `/api/v1/config/changesets/${changesetId}/apply`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { confirmHighRisk: true },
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
      .useValue(new AesGcmService('wp14-test-master-key-0123456789'))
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
        companyName: 'WP-14 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: 'Atlas-WP14-Password-123',
      },
    });
    expect(bootstrap.statusCode).toBe(200);

    const login = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas-WP14-Password-123' },
    });
    expect(login.statusCode).toBe(200);
    adminCookie = cookieHeader(login);
    adminCsrf = cookieValue(login, 'atlas_csrf') ?? '';

    const rows = await database
      .select({ tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'admin'))
      .limit(1);
    tenantId = rows[0]?.tenantId ?? '';
    expect(tenantId).toBeTruthy();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('列出全部模板包，初始均未安装', async () => {
    const response = await inject('GET', '/api/v1/templates', { cookie: adminCookie });
    expect(response.statusCode, response.body).toBe(200);
    const body = data<{
      items: Array<{ code: string; installed: boolean; closure: string[] }>;
      installed: unknown[];
    }>(response);
    expect(body.items.length).toBeGreaterThanOrEqual(19);
    expect(body.items.find((item) => item.code === 'office_leave')?.installed).toBe(false);
    expect(body.items.find((item) => item.code === 'preset_factory_food')?.closure).toContain(
      'factory_production',
    );
    expect(body.installed).toHaveLength(0);
  });

  it('安装请假模板：展开为模板来源变更集，发布后写入安装记录', async () => {
    const response = await install('office_leave');
    expect(response.statusCode, response.body).toBe(201);
    const body = data<{
      changeset: { id: string; source: string; title: string };
      templateCodes: string[];
      guideTasks: unknown[];
    }>(response);
    expect(body.changeset.source).toBe('template');
    expect(body.templateCodes).toEqual(['org_office_base', 'office_leave']);
    expect(body.changeset.title).toContain('请假申请');

    const applied = await apply(body.changeset.id);
    expect(applied.statusCode).toBe(200);

    const installed = await database
      .select()
      .from(installedTemplates)
      .where(eq(installedTemplates.tenantId, tenantId));
    expect(installed.map((row) => row.templateCode).sort()).toEqual([
      'office_leave',
      'org_office_base',
    ]);

    const object = await database
      .select()
      .from(objectDefs)
      .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.code, 'office_leave')))
      .limit(1);
    expect(object[0]?.status).toBe('active');

    const flow = await database
      .select()
      .from(flowDefs)
      .where(and(eq(flowDefs.tenantId, tenantId), eq(flowDefs.code, 'office_leave_flow')))
      .limit(1);
    expect(flow[0]?.status).toBe('published');

    const templates = await inject('GET', '/api/v1/templates', { cookie: adminCookie });
    const list = data<{ items: Array<{ code: string; installed: boolean }> }>(templates);
    expect(list.items.find((item) => item.code === 'office_leave')?.installed).toBe(true);
  });

  it('重复安装与同版本升级给出明确冲突/无更新结果', async () => {
    const duplicate = await install('office_leave');
    expect(duplicate.statusCode).toBe(409);

    const upgrade = await inject('POST', '/api/v1/templates/office_leave/upgrade', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { params: {} },
    });
    expect(upgrade.statusCode).toBe(201);
    const body = data<{ upToDate: boolean; conflicts: unknown[] }>(upgrade);
    expect(body.upToDate).toBe(true);
    expect(body.conflicts).toHaveLength(0);
  });

  it('卸载请假模板：归档对象与流程，保留基础角色包', async () => {
    const response = await inject('POST', '/api/v1/templates/office_leave/uninstall', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {},
    });
    expect(response.statusCode).toBe(201);
    const body = data<{ changeset: { id: string }; archived: { objects: string[] } }>(response);
    expect(body.archived.objects).toContain('office_leave');

    const applied = await apply(body.changeset.id);
    expect(applied.statusCode).toBe(200);

    const object = await database
      .select()
      .from(objectDefs)
      .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.code, 'office_leave')))
      .limit(1);
    expect(object[0]?.status).toBe('archived');
    const flow = await database
      .select()
      .from(flowDefs)
      .where(and(eq(flowDefs.tenantId, tenantId), eq(flowDefs.code, 'office_leave_flow')))
      .limit(1);
    expect(flow[0]?.status).toBe('archived');

    const installed = await database
      .select()
      .from(installedTemplates)
      .where(eq(installedTemplates.tenantId, tenantId));
    expect(installed.map((row) => row.templateCode)).toEqual(['org_office_base']);
  });

  it('安装行业预设：创建组织、模板对象、看板并记录完整 bundle', async () => {
    const response = await install('preset_sme_general');
    expect(response.statusCode, response.body).toBe(201);
    const body = data<{ changeset: { id: string }; templateCodes: string[] }>(response);
    expect(body.templateCodes).toContain('office_leave');
    expect(body.templateCodes).toContain('dashboard_office_default');

    const applied = await apply(body.changeset.id);
    expect(applied.statusCode).toBe(200);

    const units = await database.select().from(orgUnits).where(eq(orgUnits.tenantId, tenantId));
    expect(units.map((row) => row.code)).toContain('hq');
    expect(units.map((row) => row.code)).toContain('dept_finance');

    const dashboard = await database
      .select()
      .from(dashboards)
      .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.code, 'dash_office_default')))
      .limit(1);
    expect(dashboard[0]?.name).toBe('企业管理看板');

    const presetRow = await database
      .select()
      .from(installedTemplates)
      .where(
        and(
          eq(installedTemplates.tenantId, tenantId),
          eq(installedTemplates.templateCode, 'preset_sme_general'),
        ),
      )
      .limit(1);
    expect(presetRow[0]?.manifestJson).toMatchObject({
      templateCode: 'preset_sme_general',
    });
    expect((presetRow[0]?.manifestJson as { bundle?: string[] }).bundle).toContain('office_leave');
  });
  it('安装食品厂预设：三档报工、批次字段、留样质检与车间看板全部落地', async () => {
    const response = await install('preset_factory_food');
    expect(response.statusCode, response.body).toBe(201);
    const body = data<{ changeset: { id: string }; templateCodes: string[] }>(response);
    expect(body.templateCodes).toContain('factory_production');
    expect(body.templateCodes).toContain('dashboard_factory_default');
    expect(body.templateCodes).toContain('preset_factory_food');

    const applied = await apply(body.changeset.id);
    expect(applied.statusCode, applied.body).toBe(200);

    const workOrder = await database
      .select()
      .from(objectDefs)
      .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.code, 'mfg_work_order')))
      .limit(1);
    expect(workOrder[0]?.status).toBe('active');
    const schema = workOrder[0]?.schemaJson as { fields?: Array<{ code: string }> };
    expect(schema.fields?.map((field) => field.code)).toContain('batch_no');
    expect(schema.fields?.map((field) => field.code)).toContain('shelf_life_days');

    const foodQc = await database
      .select()
      .from(objectDefs)
      .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.code, 'food_sample_qc')))
      .limit(1);
    expect(foodQc[0]?.status).toBe('active');

    const screen = await database
      .select()
      .from(dashboards)
      .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.code, 'dash_factory_default')))
      .limit(1);
    expect(screen[0]?.isScreen).toBe(true);
  });
});
