import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, eq, sql } from 'drizzle-orm';
import * as XLSX from 'xlsx';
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

function sign(key: string, timestamp: string, nonce: string, method: string, path: string): string {
  return createHmac('sha256', key)
    .update(`${timestamp}\n${nonce}\n${method}\n${path}`, 'utf8')
    .digest('hex');
}

const OBJECT_CODE = 'expense';
const OBJECT_SCHEMA = {
  titleTemplate: '{title}',
  primaryField: 'title',
  serialRule: {
    prefix: 'BX',
    dateFormat: 'YYYYMMDD',
    seqDigits: 4,
    resetPolicy: 'daily',
    separator: '-',
  },
  fields: [
    { code: 'title', name: '标题', type: 'text', required: true },
    { code: 'code', name: '唯一编码', type: 'text', unique: true },
    { code: 'qty', name: '数量', type: 'number', required: true, config: { precision: 2 } },
    { code: 'unit_price', name: '单价', type: 'money', config: { precision: 2 } },
    {
      code: 'total',
      name: '金额',
      type: 'formula',
      config: { expr: 'MUL(qty, unit_price)', resultType: 'money', precision: 2 },
    },
    {
      code: 'lines_total',
      name: '明细合计',
      type: 'rollup',
      config: { subtableCode: 'lines', fieldCode: 'line_amount', agg: 'sum' },
    },
    { code: 'owner_org', name: '所属组织', type: 'org' },
    { code: 'secret', name: '机密备注', type: 'text' },
    {
      code: 'stage',
      name: '阶段',
      type: 'select',
      config: { options: [{ value: 'a', label: 'A' }] },
    },
  ],
  subtables: [
    {
      code: 'lines',
      name: '费用明细',
      fields: [
        { code: 'line_name', name: '明细名称', type: 'text' },
        { code: 'line_qty', name: '明细数量', type: 'number' },
        {
          code: 'line_amount',
          name: '明细金额',
          type: 'formula',
          config: { expr: 'MUL(line_qty, unit_price)', resultType: 'money', precision: 2 },
        },
      ],
    },
  ],
  layout: {
    groups: [
      {
        id: 'g_basic',
        title: '基本信息',
        columns: 2,
        items: [
          'title',
          'code',
          'qty',
          'unit_price',
          'total',
          'lines_total',
          'owner_org',
          'secret',
        ],
      },
    ],
  },
  stateMachine: {
    initial: 'planned',
    states: [
      { code: 'planned', label: '待执行', color: 'gray' },
      { code: 'in_progress', label: '执行中', color: 'blue' },
      { code: 'closed', label: '已关闭', color: 'green' },
    ],
    transitions: [
      {
        code: 'start',
        label: '开始',
        from: ['planned'],
        to: 'in_progress',
        when: { op: 'gt', field: 'qty', value: '0' },
      },
      {
        code: 'close',
        label: '关闭',
        from: ['in_progress'],
        to: 'closed',
        allowedRoles: ['manager'],
      },
    ],
  },
  printTemplates: [
    {
      code: 'std_a4',
      name: '标准打印',
      paper: 'A4',
      orientation: 'portrait',
      htmlTemplate:
        '<h1 onclick="alert(1)">单据 {{record.serial_no}}</h1><script>alert(1)</script><p>{{record.data.title}}</p><img src="https://evil.example/x.png" onerror="alert(2)">',
    },
  ],
  indexes: ['qty', 'code'],
};

describeWithDatabase('WP-09 元数据与业务记录引擎', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let adminCookie = '';
  let adminCsrf = '';
  let staffCookie = '';
  let staffCsrf = '';
  let tenantId = '';
  let hqId = '';
  let staffRoleId = '';
  let recordId = '';

  const adminPassword = 'Atlas12345';
  const staffPassword = 'Staff12345';

  async function inject(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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

  async function configChangeset(title: string, ops: unknown[]) {
    return inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { title, autoApply: true, ops },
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
      .useValue(new AesGcmService('wp09-test-master-key-0123456789'))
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
        companyName: 'WP-09 测试企业',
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
    expect(tenantId).toBeTruthy();

    const createOrg = await configChangeset('创建测试总部', [
      { op: 'org.unit.create', code: 'HQ', name: '总部', typeCode: 'company' },
    ]);
    expect(createOrg.statusCode).toBe(201);
    const tree = await inject('GET', '/api/v1/org/tree', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    hqId = data<{ items: Array<{ id: string }> }>(tree).items[0]?.id ?? '';
    expect(hqId).toBeTruthy();

    const rolesResponse = await inject('GET', '/api/v1/iam/roles', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    staffRoleId =
      data<{ items: Array<{ id: string; code: string }> }>(rolesResponse).items.find(
        (role) => role.code === 'staff',
      )?.id ?? '';

    const createStaff = await inject('POST', '/api/v1/org/users', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        username: 'staff9',
        name: '员工九',
        password: staffPassword,
        employments: [{ orgUnitId: hqId, isPrimary: true }],
      },
    });
    expect(createStaff.statusCode).toBe(201);
    const staffId = data<{ id: string }>(createStaff).id;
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
      payload: { username: 'staff9', password: staffPassword },
    });
    expect(staffLogin.statusCode).toBe(200);
    staffCookie = cookieHeader(staffLogin);
    staffCsrf = cookieValue(staffLogin, 'atlas_csrf') ?? '';

    const object = await configChangeset('创建费用申请对象', [
      {
        op: 'object.create',
        code: OBJECT_CODE,
        name: '费用申请',
        schema: OBJECT_SCHEMA,
      },
    ]);
    expect(object.statusCode).toBe(201);
    expect(data<{ autoApplied: boolean }>(object).autoApplied).toBe(true);

    const permissions = await configChangeset('授予员工对象权限与字段裁剪', [
      {
        op: 'role.perm.set',
        roleCode: 'staff',
        grant: ['obj:expense:read', 'obj:expense:export', 'obj:expense:print'],
      },
      { op: 'role.data_scope.set', roleCode: 'staff', objectCode: OBJECT_CODE, scopeType: 'dept' },
      {
        op: 'role.field_perm.set',
        roleCode: 'staff',
        objectCode: OBJECT_CODE,
        fieldCode: 'secret',
        access: 'hidden',
      },
    ]);
    expect(permissions.statusCode).toBe(201);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('创建记录时执行公式、子表公式、汇总、编号、标题、归属、历史与发件箱', async () => {
    const response = await inject('POST', `/api/v1/records/${OBJECT_CODE}`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        data: {
          title: '差旅费用',
          code: 'EXP-001',
          qty: '2',
          unit_price: '3.5',
          owner_org: hqId,
          secret: '仅管理员可见',
          stage: 'a',
        },
        subtables: {
          lines: [
            { line_name: '交通', line_qty: '2' },
            { line_name: '住宿', line_qty: '1' },
          ],
        },
      },
    });
    expect(response.statusCode).toBe(201);
    const record = data<{
      id: string;
      serialNo: string;
      title: string;
      data: Record<string, unknown>;
      subtables: Record<string, Array<Record<string, unknown>>>;
      status: string;
      actions: Array<{ code: string }>;
      version: number;
    }>(response);
    recordId = record.id;
    expect(record.serialNo).toMatch(/^BX-\d{8}-0001$/);
    expect(record.title).toBe('差旅费用');
    expect(record.status).toBe('planned');
    expect(String(record.data.total)).toBe('7');
    expect(String(record.data.lines_total)).toBe('10.5');
    expect(record.data.secret).toBe('仅管理员可见');
    expect(record.subtables.lines?.[0]?.line_amount).toBe('7');
    expect(record.subtables.lines?.[1]?.line_amount).toBe('3.5');
    expect(record.actions.map((action) => action.code)).toEqual(['start']);
    expect(record.version).toBe(1);

    const histories = await inject('GET', `/api/v1/records/${OBJECT_CODE}/${recordId}/histories`, {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(histories.statusCode).toBe(200);
    expect(data<{ items: Array<{ action: string }> }>(histories).items[0]?.action).toBe('create');

    const eventRows = await database.execute(sql`
      select event_type from domain_events
      where tenant_id = ${tenantId} and aggregate_id = ${recordId}
    `);
    expect(eventRows.rows.map((row) => row.event_type)).toContain('record.created');
  });

  it('对象读取按字段权限裁剪，隐藏字段不可查询且不出现在详情与历史', async () => {
    const detail = await inject('GET', `/api/v1/records/${OBJECT_CODE}/${recordId}`, {
      cookie: staffCookie,
      csrf: staffCsrf,
    });
    expect(detail.statusCode).toBe(200);
    const record = data<{ data: Record<string, unknown> }>(detail);
    expect(record.data.title).toBe('差旅费用');
    expect(record.data.secret).toBeUndefined();

    const object = await inject('GET', `/api/v1/meta/objects/${OBJECT_CODE}`, {
      cookie: staffCookie,
      csrf: staffCsrf,
    });
    expect(object.statusCode).toBe(200);
    const schema = data<{ schema: { fields: Array<{ code: string }>; printTemplates: unknown[] } }>(
      object,
    ).schema;
    expect(schema.fields.map((field) => field.code)).not.toContain('secret');
    expect(schema.printTemplates).toEqual([]);

    const views = await inject('GET', `/api/v1/meta/objects/${OBJECT_CODE}/views`, {
      cookie: staffCookie,
      csrf: staffCsrf,
    });
    expect(views.statusCode).toBe(200);
    expect(data<{ items: unknown[] }>(views).items).toEqual([]);

    const saveView = await inject('POST', `/api/v1/meta/objects/${OBJECT_CODE}/views`, {
      cookie: staffCookie,
      csrf: staffCsrf,
      payload: {
        code: 'my_open',
        name: '我的待执行',
        config: {
          columns: ['title', 'qty', 'total'],
          filterAst: { op: 'eq', field: 'status', value: 'planned' },
          sorts: [{ field: 'qty', direction: 'desc' }],
        },
      },
    });
    expect(saveView.statusCode).toBe(200);
    expect(data<{ code: string; isPublic: boolean }>(saveView)).toMatchObject({
      code: 'my_open',
      isPublic: false,
    });

    const viewsAfter = await inject('GET', `/api/v1/meta/objects/${OBJECT_CODE}/views`, {
      cookie: staffCookie,
      csrf: staffCsrf,
    });
    expect(viewsAfter.statusCode).toBe(200);
    expect(
      data<{ items: Array<{ code: string; isPublic: boolean }> }>(viewsAfter).items,
    ).toContainEqual(expect.objectContaining({ code: 'my_open', isPublic: false }));

    const hiddenFilter = await inject('POST', `/api/v1/records/${OBJECT_CODE}/query`, {
      cookie: staffCookie,
      csrf: staffCsrf,
      payload: {
        filterAst: { op: 'eq', field: 'secret', value: '仅管理员可见' },
        page: 1,
        pageSize: 20,
      },
    });
    expect(hiddenFilter.statusCode).toBe(400);
    expect(hiddenFilter.json<{ error: { code: string } }>().error.code).toBe(
      'META_VALIDATION_FAILED',
    );

    const list = await inject('POST', `/api/v1/records/${OBJECT_CODE}/query`, {
      cookie: staffCookie,
      csrf: staffCsrf,
      payload: { page: 1, pageSize: 20 },
    });
    expect(list.statusCode).toBe(200);
    const items = data<{ items: Array<{ data: Record<string, unknown> }> }>(list).items;
    expect(items).toHaveLength(1);
    expect(items[0]?.data.secret).toBeUndefined();
  });

  it('唯一性、乐观锁与状态机动作按契约执行', async () => {
    const duplicate = await inject('POST', `/api/v1/records/${OBJECT_CODE}`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { data: { title: '重复编码', code: 'EXP-001', qty: '1' } },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json<{ error: { code: string } }>().error.code).toBe('META_UNIQUE_CONFLICT');

    const update = await inject('PATCH', `/api/v1/records/${OBJECT_CODE}/${recordId}`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { data: { qty: '3' }, version: 1 },
    });
    expect(update.statusCode).toBe(200);
    const updated = data<{ version: number; data: Record<string, unknown> }>(update);
    expect(updated.version).toBe(2);
    expect(String(updated.data.total)).toBe('10.5');

    const stale = await inject('PATCH', `/api/v1/records/${OBJECT_CODE}/${recordId}`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { data: { qty: '4' }, version: 1 },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json<{ error: { code: string } }>().error.code).toBe('META_VERSION_CONFLICT');

    const action = await inject('POST', `/api/v1/records/${OBJECT_CODE}/${recordId}/action`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { action: 'start', comment: '开始执行' },
    });
    expect(action.statusCode).toBe(200);
    const afterAction = data<{ status: string; actions: Array<{ code: string }> }>(action);
    expect(afterAction.status).toBe('in_progress');
    expect(afterAction.actions.map((item) => item.code)).toEqual(['close']);

    const comment = await inject('POST', `/api/v1/records/${OBJECT_CODE}/${recordId}/comments`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { content: '已核对', mentionIds: [], attachments: [] },
    });
    expect(comment.statusCode).toBe(201);
    const comments = await inject('GET', `/api/v1/records/${OBJECT_CODE}/${recordId}/comments`, {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(comments.statusCode).toBe(200);
    expect(data<{ items: Array<{ content: string }> }>(comments).items[0]?.content).toBe('已核对');
  });

  it('参数化查询支持比较、集合、文本、空值、嵌套逻辑与排序白名单', async () => {
    const cases: Array<{ name: string; filterAst: unknown; expected: number }> = [
      {
        name: '比较',
        filterAst: { op: 'gte', field: 'qty', value: '3' },
        expected: 1,
      },
      {
        name: '集合',
        filterAst: { op: 'in', field: 'code', value: ['EXP-001', 'EXP-404'] },
        expected: 1,
      },
      {
        name: '反向集合',
        filterAst: { op: 'not_in', field: 'code', value: ['EXP-404'] },
        expected: 1,
      },
      {
        name: '区间',
        filterAst: { op: 'between', field: 'qty', value: ['2', '5'] },
        expected: 1,
      },
      {
        name: '文本包含',
        filterAst: { op: 'contains', field: 'title', value: '差旅' },
        expected: 1,
      },
      {
        name: '空值',
        filterAst: { op: 'is_empty', field: 'code' },
        expected: 0,
      },
      {
        name: '嵌套逻辑',
        filterAst: {
          logic: 'and',
          conditions: [
            { op: 'starts_with', field: 'title', value: '差旅' },
            { logic: 'not', condition: { op: 'eq', field: 'code', value: 'EXP-404' } },
          ],
        },
        expected: 1,
      },
    ];
    for (const item of cases) {
      const response = await inject('POST', `/api/v1/records/${OBJECT_CODE}/query`, {
        cookie: staffCookie,
        csrf: staffCsrf,
        payload: { filterAst: item.filterAst, page: 1, pageSize: 20 },
      });
      expect(response.statusCode, item.name).toBe(200);
      expect(data<{ total: number }>(response).total, item.name).toBe(item.expected);
    }

    const sorted = await inject('POST', `/api/v1/records/${OBJECT_CODE}/query`, {
      cookie: staffCookie,
      csrf: staffCsrf,
      payload: { sorts: [{ field: 'qty', direction: 'desc' }], page: 1, pageSize: 20 },
    });
    expect(sorted.statusCode).toBe(200);

    const badSort = await inject('POST', `/api/v1/records/${OBJECT_CODE}/query`, {
      cookie: staffCookie,
      csrf: staffCsrf,
      payload: { sorts: [{ field: 'not_a_field', direction: 'desc' }], page: 1, pageSize: 20 },
    });
    expect(badSort.statusCode).toBe(400);

    const badOperator = await inject('POST', `/api/v1/records/${OBJECT_CODE}/query`, {
      cookie: staffCookie,
      csrf: staffCsrf,
      payload: { filterAst: { op: 'sql_inject', field: 'qty', value: '1' }, page: 1, pageSize: 20 },
    });
    expect(badOperator.statusCode).toBe(400);
  });

  it('Excel 导入预览/提交与遵守字段权限的导出下载可闭环', async () => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ['标题', '唯一编码', '数量', '单价', '所属组织'],
      ['导入费用', 'EXP-002', '4', '2', hqId],
      ['缺少标题', 'EXP-003', '', '1', hqId],
    ]);
    XLSX.utils.book_append_sheet(workbook, sheet, '费用申请');
    const contentBase64 = (
      XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    ).toString('base64');

    const preview = await inject('POST', `/api/v1/records/${OBJECT_CODE}/import/preview`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { filename: '费用导入.xlsx', contentBase64 },
    });
    expect(preview.statusCode).toBe(200);
    const previewData = data<{
      token: string;
      total: number;
      passed: number;
      failed: number;
    }>(preview);
    expect(previewData.total).toBe(2);
    expect(previewData.passed).toBe(1);
    expect(previewData.failed).toBe(1);

    const commit = await inject('POST', `/api/v1/records/${OBJECT_CODE}/import/commit`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { token: previewData.token },
    });
    expect(commit.statusCode).toBe(400);
    expect(commit.json<{ error: { code: string } }>().error.code).toBe('META_VALIDATION_FAILED');

    const validWorkbook = XLSX.utils.book_new();
    const validSheet = XLSX.utils.aoa_to_sheet([
      ['标题', '唯一编码', '数量', '单价', '所属组织'],
      ['导入费用', 'EXP-002', '4', '2', hqId],
    ]);
    XLSX.utils.book_append_sheet(validWorkbook, validSheet, '费用申请');
    const validPreview = await inject('POST', `/api/v1/records/${OBJECT_CODE}/import/preview`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        contentBase64: (
          XLSX.write(validWorkbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
        ).toString('base64'),
      },
    });
    expect(validPreview.statusCode).toBe(200);
    const validToken = data<{ token: string; passed: number }>(validPreview).token;
    const validCommit = await inject('POST', `/api/v1/records/${OBJECT_CODE}/import/commit`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { token: validToken },
    });
    expect(validCommit.statusCode).toBe(200);
    expect(data<{ created: number }>(validCommit).created).toBe(1);

    const exported = await inject('POST', `/api/v1/records/${OBJECT_CODE}/export`, {
      cookie: staffCookie,
      csrf: staffCsrf,
      payload: { limit: 100 },
    });
    expect(exported.statusCode).toBe(200);
    const task = data<{ taskId: string; status: string }>(exported);
    expect(task.status).toBe('completed');
    const download = await inject('GET', `/api/v1/records/exports/${task.taskId}`, {
      cookie: staffCookie,
      csrf: staffCsrf,
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toContain('spreadsheetml');
  });

  it('打印 HTML 经过白名单净化；开放接口记录读写与幂等可用', async () => {
    const print = await inject('POST', `/api/v1/records/${OBJECT_CODE}/${recordId}/print`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { templateCode: 'std_a4', format: 'html' },
    });
    expect(print.statusCode).toBe(200);
    const html = data<{ html: string }>(print).html;
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('https://evil.example');
    expect(html).toContain('差旅费用');

    const pdf = await inject('POST', `/api/v1/records/${OBJECT_CODE}/${recordId}/print`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { templateCode: 'std_a4', format: 'pdf' },
    });
    expect(pdf.statusCode).toBe(503);
    expect(pdf.json<{ error: { code: string } }>().error.code).toBe('PRINT_PDF_UNAVAILABLE');

    const createKey = await inject('POST', '/api/v1/system/api-keys', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        name: 'WP-09 OpenAPI Key',
        roleCodes: ['super_admin'],
        allowedScopes: ['records:read', 'records:write'],
      },
    });
    expect(createKey.statusCode).toBe(201);
    const key = data<{ id: string; keyId: string; secret: string }>(createKey);

    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomUUID();
    const path = `/api/v1/open/records/${OBJECT_CODE}/query`;
    const signature = sign(key.secret, timestamp, nonce, 'POST', path);
    const openQuery = await inject('POST', path, {
      payload: { page: 1, pageSize: 20 },
      headers: {
        'x-api-key': key.keyId,
        'x-signature': signature,
        'x-timestamp': timestamp,
        'x-nonce': nonce,
      },
    });
    expect(openQuery.statusCode).toBe(200);
    expect(data<{ total: number }>(openQuery).total).toBeGreaterThanOrEqual(1);

    const idempotencyKey = randomUUID();
    const createPath = `/api/v1/open/records/${OBJECT_CODE}`;
    const createTimestamp = String(Math.floor(Date.now() / 1000));
    const createNonce = randomUUID();
    const createSignature = sign(key.secret, createTimestamp, createNonce, 'POST', createPath);
    const createOpen = await inject('POST', createPath, {
      payload: { data: { title: '开放接口费用', code: 'EXP-OPEN-1', qty: '1' } },
      headers: {
        'x-api-key': key.keyId,
        'x-signature': createSignature,
        'x-timestamp': createTimestamp,
        'x-nonce': createNonce,
        'idempotency-key': idempotencyKey,
      },
    });
    expect(createOpen.statusCode).toBe(201);
    const first = data<{ id: string; serialNo: string }>(createOpen);

    const retryTimestamp = String(Math.floor(Date.now() / 1000));
    const retryNonce = randomUUID();
    const retrySignature = sign(key.secret, retryTimestamp, retryNonce, 'POST', createPath);
    const retry = await inject('POST', createPath, {
      payload: { data: { title: '开放接口费用', code: 'EXP-OPEN-1', qty: '1' } },
      headers: {
        'x-api-key': key.keyId,
        'x-signature': retrySignature,
        'x-timestamp': retryTimestamp,
        'x-nonce': retryNonce,
        'idempotency-key': idempotencyKey,
      },
    });
    expect(retry.statusCode).toBe(201);
    expect(data<{ id: string }>(retry).id).toBe(first.id);
    expect(first.serialNo).toMatch(/^BX-\d{8}-\d{4}$/);

    const auditRows = await database.execute(sql`
      select detail_json from audit_logs
      where tenant_id = ${tenantId} and action = 'record.create' and target_id = ${first.id}
      order by ts desc limit 1
    `);
    expect((auditRows.rows[0]?.detail_json as Record<string, unknown> | undefined)?.apiKeyId).toBe(
      key.id,
    );
  });
});
