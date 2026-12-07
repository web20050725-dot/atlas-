import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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
import { auditLogs } from '../src/common/db/schema/report';
import { notifications } from '../src/common/db/schema/automation';
import { flowInstances, flowTasks } from '../src/common/db/schema/flow';
import { records } from '../src/common/db/schema/meta';
import { employments, jobGrades, orgUnits, positions } from '../src/common/db/schema/org';
import { buildOrgPath } from '../src/modules/org/org.domain';
import { OrgService } from '../src/modules/org/org.service';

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

describeWithDatabase('WP-06 组织与人员模块', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let adminId: string;
  let tenantId: string;
  let cookie = '';
  let csrf = '';
  let hqId: string;
  let deptAId: string;
  let deptBId: string;
  let managerId: string;
  let subordinateId: string;
  const adminPassword = 'Atlas12345';

  async function inject(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    options: { payload?: unknown; useAuth?: boolean } = {},
  ): Promise<InjectResponse> {
    const headers: Record<string, string> = {};
    if (options.useAuth !== false && cookie) headers.cookie = cookie;
    if (options.useAuth !== false && csrf && !['GET', 'HEAD'].includes(method)) {
      headers['x-csrf-token'] = csrf;
    }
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
        companyName: 'WP-06 测试企业',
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
    cookie = cookieHeader(login);
    csrf = cookieValue(login, 'atlas_csrf') ?? '';
    expect(cookie).toContain('atlas_sid=');
    expect(csrf).toBeTruthy();

    const adminRows = await database
      .select({ id: sql<string>`id`, tenantId: sql<string>`tenant_id` })
      .from(sql`users`)
      .where(sql`username = 'admin'`)
      .limit(1);
    adminId = adminRows[0]?.id ?? '';
    tenantId = adminRows[0]?.tenantId ?? '';

    hqId = randomUUID();
    deptAId = randomUUID();
    deptBId = randomUUID();
    await database.insert(orgUnits).values([
      {
        id: hqId,
        tenantId,
        typeCode: 'company',
        name: '总部',
        code: 'HQ',
        leaderId: adminId,
        path: buildOrgPath(null, hqId),
        depth: 0,
        sort: 10,
      },
      {
        id: deptAId,
        tenantId,
        parentId: hqId,
        typeCode: 'dept',
        name: '研发部',
        code: 'RD',
        path: buildOrgPath(buildOrgPath(null, hqId), deptAId),
        depth: 1,
        sort: 10,
      },
      {
        id: deptBId,
        tenantId,
        parentId: hqId,
        typeCode: 'dept',
        name: '生产部',
        code: 'MFG',
        path: buildOrgPath(buildOrgPath(null, hqId), deptBId),
        depth: 1,
        sort: 20,
      },
    ]);
    await database.insert(jobGrades).values([
      { tenantId, code: 'G5', name: '专员', level: 5 },
      { tenantId, code: 'G8', name: '总监', level: 8 },
    ]);
    await database.insert(positions).values([
      { tenantId, code: 'P_DEV', name: '开发工程师', gradeCode: 'G5' },
      { tenantId, code: 'P_MGR', name: '部门经理', gradeCode: 'G8' },
    ]);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('读取组织类型、组织树、岗位与职级', async () => {
    const types = await inject('GET', '/api/v1/org/types');
    expect(types.statusCode).toBe(200);
    const typeRows = data<Array<{ code: string }>>(types);
    expect(typeRows.map((row) => row.code)).toEqual([
      'group',
      'company',
      'dept',
      'factory',
      'workshop',
      'line',
      'team',
      'station',
      'warehouse',
    ]);

    const tree = await inject('GET', '/api/v1/org/tree');
    expect(tree.statusCode).toBe(200);
    const treeData = data<{ total: number; items: Array<{ code: string; children: unknown[] }> }>(
      tree,
    );
    expect(treeData.total).toBe(3);
    expect(treeData.items).toHaveLength(1);
    expect(treeData.items[0]?.code).toBe('HQ');
    expect(treeData.items[0]?.children).toHaveLength(2);

    const positionsResponse = await inject('GET', '/api/v1/org/positions');
    expect(positionsResponse.statusCode).toBe(200);
    expect(data<Array<{ code: string }>>(positionsResponse).map((row) => row.code)).toEqual([
      'P_DEV',
      'P_MGR',
    ]);

    const gradesResponse = await inject('GET', '/api/v1/org/grades');
    expect(gradesResponse.statusCode).toBe(200);
    expect(data<Array<{ code: string }>>(gradesResponse).map((row) => row.code)).toEqual([
      'G8',
      'G5',
    ]);
  });

  it('新建人员、任职校验、列表筛选与账号冲突', async () => {
    const manager = await inject('POST', '/api/v1/org/users', {
      payload: {
        username: 'manager01',
        name: '研发经理',
        phone: '13800000001',
        email: 'manager01@example.com',
        password: 'Manager12345',
        employments: [{ orgUnitId: deptAId, positionId: null, isPrimary: true, gradeCode: 'G8' }],
      },
    });
    expect(manager.statusCode).toBe(201);
    const managerData = data<{ id: string; username: string; mustChangePassword: boolean }>(
      manager,
    );
    managerId = managerData.id;
    expect(managerData.mustChangePassword).toBe(true);

    await database.update(orgUnits).set({ leaderId: managerId }).where(eq(orgUnits.id, deptAId));

    const developer = await inject('POST', '/api/v1/org/users', {
      payload: {
        username: 'dev01',
        name: '开发专员',
        password: 'Developer12345',
        employments: [
          {
            orgUnitId: deptAId,
            positionId: null,
            unitId: deptAId,
            isPrimary: true,
            gradeCode: 'G5',
            managerId,
          },
          {
            orgUnitId: deptBId,
            isPrimary: false,
            gradeCode: 'G5',
          },
        ],
      },
    });
    expect(developer.statusCode).toBe(201);
    const developerData = data<{
      id: string;
      employments: Array<{ isPrimary: boolean; orgUnitCode: string }>;
    }>(developer);
    subordinateId = developerData.id;
    expect(developerData.employments.filter((item) => item.isPrimary)).toHaveLength(1);
    expect(developerData.employments.find((item) => item.isPrimary)?.orgUnitCode).toBe('RD');

    const noPrimary = await inject('POST', '/api/v1/org/users', {
      payload: {
        username: 'bad01',
        name: '无主职',
        password: 'BadPerson12345',
        employments: [{ orgUnitId: deptAId, isPrimary: false }],
      },
    });
    expect(noPrimary.statusCode).toBe(400);
    expect(noPrimary.json<{ error: { code: string } }>().error.code).toBe('VALIDATION_FAILED');

    const duplicate = await inject('POST', '/api/v1/org/users', {
      payload: {
        username: 'dev01',
        name: '重复账号',
        password: 'Developer12345',
        employments: [{ orgUnitId: deptAId, isPrimary: true }],
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json<{ error: { code: string } }>().error.code).toBe('CONFLICT');

    const list = await inject(
      'GET',
      '/api/v1/org/users?orgId=' + deptAId + '&includeSub=true&page=1&pageSize=10',
    );
    expect(list.statusCode).toBe(200);
    const listData = data<{ total: number; items: Array<{ username: string }> }>(list);
    expect(listData.total).toBe(2);
    expect(listData.items.map((item) => item.username).sort()).toEqual(['dev01', 'manager01']);

    const search = await inject('GET', '/api/v1/org/users?q=dev&page=1&pageSize=10');
    expect(search.statusCode).toBe(200);
    expect(data<{ total: number }>(search).total).toBe(1);

    const update = await inject('PATCH', `/api/v1/org/users/${subordinateId}`, {
      payload: { name: '高级开发专员' },
    });
    expect(update.statusCode).toBe(200);
    expect(data<{ name: string }>(update).name).toBe('高级开发专员');
  });

  it('调岗保留历史并将旧任职结束', async () => {
    const before = await database
      .select()
      .from(employments)
      .where(and(eq(employments.tenantId, tenantId), eq(employments.userId, subordinateId)));
    const primary = before.find((row) => row.isPrimary);
    expect(primary).toBeTruthy();

    const replaced = await inject('PUT', `/api/v1/org/users/${subordinateId}/employments`, {
      payload: {
        employments: [
          {
            orgUnitId: deptBId,
            positionId: null,
            isPrimary: true,
            gradeCode: 'G5',
            startAt: '2026-12-07',
          },
        ],
      },
    });
    expect(replaced.statusCode).toBe(200);
    const replacedData = data<{
      employments: Array<{ orgUnitCode: string; isPrimary: boolean; endAt: string | null }>;
    }>(replaced);
    const active = replacedData.employments.filter((item) => item.endAt === null);
    expect(active).toHaveLength(1);
    expect(active[0]?.orgUnitCode).toBe('MFG');
    const history = replacedData.employments.find((item) => item.orgUnitCode === 'RD');
    expect(history?.endAt).toBeTruthy();
  });

  it('重置密码返回一次性临时密码并保持首登改密标记', async () => {
    const response = await inject('POST', `/api/v1/org/users/${subordinateId}/reset-password`, {
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    const temporaryPassword = data<{ temporaryPassword: string }>(response).temporaryPassword;
    expect(temporaryPassword).toMatch(/^Atlas@/);

    const login = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'dev01', password: temporaryPassword },
      useAuth: false,
    });
    expect(login.statusCode).toBe(200);
    expect(data<{ user: { mustChangePassword: boolean } }>(login).user.mustChangePassword).toBe(
      true,
    );
  });

  it('离职办理在单事务内完成停用、转交、清空负责人和审计', async () => {
    const successor = await inject('POST', '/api/v1/org/users', {
      payload: {
        username: 'successor01',
        name: '接替人',
        password: 'Successor12345',
        employments: [{ orgUnitId: deptBId, isPrimary: true }],
      },
    });
    expect(successor.statusCode).toBe(201);
    const successorId = data<{ id: string }>(successor).id;

    await database
      .update(orgUnits)
      .set({ leaderId: subordinateId })
      .where(eq(orgUnits.id, deptAId));

    const [record] = await database
      .insert(records)
      .values({
        tenantId,
        objectCode: 'leave_request',
        title: '待处理请假单',
        ownerUserId: subordinateId,
        createdBy: subordinateId,
        updatedBy: subordinateId,
        flowStatus: 'running',
      })
      .returning({ id: records.id });
    expect(record?.id).toBeTruthy();
    const [instance] = await database
      .insert(flowInstances)
      .values({
        tenantId,
        flowCode: 'leave',
        flowVersion: 1,
        recordId: record?.id ?? '',
        objectCode: 'leave_request',
        status: 'running',
        currentNodeIds: ['n1'],
        startedBy: subordinateId,
      })
      .returning({ id: flowInstances.id });
    const [task] = await database
      .insert(flowTasks)
      .values({
        tenantId,
        instanceId: instance?.id ?? '',
        recordId: record?.id ?? '',
        nodeId: 'n1',
        nodeName: '直属主管审批',
        assigneeId: subordinateId,
        taskType: 'approve',
        status: 'pending',
      })
      .returning({ id: flowTasks.id });

    const response = await inject('POST', `/api/v1/org/users/${subordinateId}/offboard`, {
      payload: { transferToUserId: successorId, revokeIdentities: true },
    });
    expect(response.statusCode).toBe(200);
    const offboard = data<{
      status: string;
      transferredTasks: number;
      transferredRecords: number;
      clearedUnits: string[];
    }>(response);
    expect(offboard.status).toBe('disabled');
    expect(offboard.transferredTasks).toBe(1);
    expect(offboard.transferredRecords).toBe(1);
    expect(offboard.clearedUnits).toContain('研发部');

    const userRows = await database
      .select({ status: sql<string>`status` })
      .from(sql`users`)
      .where(sql`id = ${subordinateId}`);
    expect(userRows[0]?.status).toBe('disabled');

    const activeEmployments = await database.execute<{ count: number }>(sql`
      select count(*)::int as count from employments
      where tenant_id = ${tenantId} and user_id = ${subordinateId} and end_at is null
    `);
    expect(activeEmployments.rows[0]?.count).toBe(0);

    const taskRows = await database
      .select({ assigneeId: flowTasks.assigneeId })
      .from(flowTasks)
      .where(eq(flowTasks.id, task?.id ?? ''));
    expect(taskRows[0]?.assigneeId).toBe(successorId);

    const recordRows = await database
      .select({ ownerUserId: records.ownerUserId })
      .from(records)
      .where(eq(records.id, record?.id ?? ''));
    expect(recordRows[0]?.ownerUserId).toBe(successorId);

    const unitRows = await database
      .select({ leaderId: orgUnits.leaderId })
      .from(orgUnits)
      .where(eq(orgUnits.id, deptAId));
    expect(unitRows[0]?.leaderId).toBeNull();

    const notificationsRows = await database
      .select({ title: notifications.title })
      .from(notifications)
      .where(and(eq(notifications.tenantId, tenantId), eq(notifications.category, 'guide')));
    expect(notificationsRows[0]?.title).toContain('负责人');

    const auditRows = await database
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.action, 'org.user_offboard')));
    expect(auditRows).toHaveLength(1);
  });

  it('Excel 模板可下载，预览识别错误，提交后创建人员', async () => {
    const template = await inject('GET', '/api/v1/org/users/import-template');
    expect(template.statusCode).toBe(200);
    expect(String(template.headers['content-disposition'])).toContain(
      'atlas-org-users-template.xlsx',
    );

    const service = app.get(OrgService);
    const templateBuffer = service.buildImportTemplate();
    const previewValid = await inject('POST', '/api/v1/org/users/import/preview', {
      payload: { contentBase64: templateBuffer.toString('base64') },
    });
    expect(previewValid.statusCode).toBe(200);
    const previewData = data<{
      rows: Array<{ username: string }>;
      summary: { total: number; valid: number; invalid: number };
    }>(previewValid);
    expect(previewData.summary).toEqual({ total: 1, valid: 1, invalid: 0 });

    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ['账号', '姓名', '组织编码', '岗位编码', '直属上级账号', '是否主职', '入职日期'],
      ['import01', '导入员工', 'HQ', 'P_DEV', 'manager01', '是', '2026-12-01'],
      ['import02', '导入员工2', 'NOT_EXIST', '', '', '是', '2026-12-01'],
    ]);
    XLSX.utils.book_append_sheet(workbook, sheet, '人员导入');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const preview = await inject('POST', '/api/v1/org/users/import/preview', {
      payload: { contentBase64: buffer.toString('base64') },
    });
    expect(preview.statusCode).toBe(200);
    const previewRows = data<{
      rows: Array<{ username: string; validation: { valid: boolean; errors: string[] } }>;
      summary: { total: number; valid: number; invalid: number };
    }>(preview);
    expect(previewRows.summary).toEqual({ total: 2, valid: 1, invalid: 1 });
    expect(previewRows.rows[1]?.validation.errors.join('')).toContain('NOT_EXIST');

    const validRows = previewRows.rows
      .filter((row) => row.validation.valid)
      .map(({ validation: _validation, ...row }) => row);
    const commit = await inject('POST', '/api/v1/org/users/import/commit', {
      payload: { rows: validRows },
    });
    expect(commit.statusCode).toBe(200);
    const commitData = data<{ users: number; employments: number; temporaryPassword?: string }>(
      commit,
    );
    expect(commitData.users).toBe(1);
    expect(commitData.employments).toBe(1);
    expect(commitData.temporaryPassword).toMatch(/^Atlas@/);

    const imported = await database.execute<{ count: number }>(sql`
      select count(*)::int as count from users
      where tenant_id = ${tenantId} and username = 'import01'
    `);
    expect(imported.rows[0]?.count).toBe(1);

    const duplicate = await inject('POST', '/api/v1/org/users/import/commit', {
      payload: { rows: validRows },
    });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json<{ error: { code: string } }>().error.code).toBe('VALIDATION_FAILED');
  });

  it('生成邀请链接并写入审计', async () => {
    const response = await inject('POST', '/api/v1/org/invites', {
      payload: {
        orgUnitId: deptBId,
        roleIds: [],
        maxUses: 3,
        expiresInHours: 24,
      },
    });
    expect(response.statusCode).toBe(201);
    const invite = data<{ token: string; inviteUrl: string; maxUses: number }>(response);
    expect(invite.token.length).toBeGreaterThan(20);
    expect(invite.inviteUrl).toBe(`/invite/${invite.token}`);
    expect(invite.maxUses).toBe(3);
  });
});
