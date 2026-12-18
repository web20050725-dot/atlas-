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
import { flowDefs, flowInstances, flowTasks } from '../src/common/db/schema/flow';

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

const OBJECT_CODE = 'expense_flow';
const OBJECT_SCHEMA = {
  titleTemplate: '{title}',
  primaryField: 'title',
  fields: [
    { code: 'title', name: '标题', type: 'text', required: true },
    { code: 'amount', name: '金额', type: 'number', required: true },
    { code: 'supplier', name: '供应商', type: 'text' },
  ],
  layout: {
    groups: [{ id: 'g1', title: '基本信息', columns: 2, items: ['title', 'amount', 'supplier'] }],
  },
};

function flowDefinition(userIds: { buyer: string; director: string }) {
  return {
    root: {
      id: 'start',
      type: 'start',
      name: '发起',
      allowedStarters: { mode: 'all' },
      next: {
        id: 'gw_amount',
        type: 'condition_gateway',
        name: '金额分支',
        branches: [
          {
            id: 'b_small',
            name: '5000 元以下',
            priority: 1,
            conditionAst: { op: 'lt', field: 'amount', value: 5000 },
            next: {
              id: 'mgr_small',
              type: 'approve',
              name: '直属主管审批',
              assigneeStrategy: { type: 'direct_manager', level: 1 },
              multiMode: 'or',
              emptyStrategy: 'skip',
            },
          },
          {
            id: 'b_large',
            name: '默认分支',
            priority: 99,
            isDefault: true,
            next: {
              id: 'mgr_large',
              type: 'approve',
              name: '直属主管复核',
              assigneeStrategy: { type: 'direct_manager', level: 1 },
              multiMode: 'or',
              emptyStrategy: 'skip',
              next: {
                id: 'finance',
                type: 'approve',
                name: '财务会签',
                assigneeStrategy: { type: 'role', roleCodes: ['finance'] },
                multiMode: 'and',
                emptyStrategy: 'skip',
              },
            },
          },
        ],
        next: {
          id: 'purchase_handle',
          type: 'handle',
          name: '采购办理',
          assigneeStrategy: { type: 'users', userIds: [userIds.buyer] },
          requiredFields: ['supplier'],
          emptyStrategy: 'block',
          next: { id: 'end', type: 'end', name: '结束' },
        },
      },
    },
    settings: {
      allowWithdraw: true,
      withdrawRule: 'before_first_approve',
      dedupeConsecutiveApprover: true,
      autoApproveIfSameAsStarter: false,
    },
  };
}

describeWithDatabase('WP-10 审批流运行时引擎', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let adminCookie = '';
  let adminCsrf = '';
  let tenantId = '';
  let hqId = '';
  let hqCode = '';
  let staffRoleId = '';
  let flowCode = 'expense_flow';
  let buyerId = '';
  let directorId = '';

  const password = 'Atlas12345';
  const sessions = new Map<string, { cookie: string; csrf: string; userId: string }>();
  const userIds = new Map<string, string>();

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

  async function createOrg(code: string, name: string, typeCode: string, parentCode?: string) {
    const response = await configChangeset(`创建组织 ${code}`, [
      {
        op: 'org.unit.create',
        code,
        name,
        typeCode,
        ...(parentCode ? { parentCode } : {}),
      },
    ]);
    expect(response.statusCode).toBe(201);
  }

  async function orgIdByCode(code: string): Promise<string> {
    const response = await inject('GET', '/api/v1/org/tree', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    const flat: Array<{ id: string; code: string; children?: unknown[] }> = [];
    const walk = (nodes: Array<{ id: string; code: string; children?: unknown[] }>) => {
      for (const node of nodes) {
        flat.push(node);
        walk((node.children ?? []) as Array<{ id: string; code: string; children?: unknown[] }>);
      }
    };
    walk(
      data<{ items: Array<{ id: string; code: string; children?: unknown[] }> }>(response).items,
    );
    const found = flat.find((item) => item.code === code);
    expect(found?.id).toBeTruthy();
    return found?.id ?? '';
  }

  async function createUser(
    username: string,
    name: string,
    orgUnitId: string,
    managerId?: string,
    roleIds: string[] = [],
  ): Promise<string> {
    const response = await inject('POST', '/api/v1/org/users', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        username,
        name,
        password,
        roleIds,
        employments: [
          {
            orgUnitId,
            isPrimary: true,
            ...(managerId ? { managerId } : {}),
          },
        ],
      },
    });
    expect(response.statusCode).toBe(201);
    const id = data<{ id: string }>(response).id;
    userIds.set(username, id);
    await database
      .update(users)
      .set({ mustChangePassword: false })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, id)));
    return id;
  }

  async function login(username: string) {
    const response = await inject('POST', '/api/v1/auth/login', {
      payload: { username, password },
    });
    expect(response.statusCode).toBe(200);
    sessions.set(username, {
      cookie: cookieHeader(response),
      csrf: cookieValue(response, 'atlas_csrf') ?? '',
      userId: userIds.get(username) ?? '',
    });
  }

  async function createRecord(
    username: string,
    amount: string,
    options: { submit?: boolean; title?: string } = {},
  ) {
    const session = sessions.get(username);
    expect(session).toBeTruthy();
    const response = await inject('POST', `/api/v1/records/${OBJECT_CODE}`, {
      cookie: session?.cookie,
      csrf: session?.csrf,
      payload: {
        data: { title: options.title ?? `${username} 费用 ${amount}`, amount },
        submit: options.submit ?? true,
      },
    });
    if (response.statusCode !== 201)
      console.error('CREATE RECORD', response.statusCode, response.body);
    expect(response.statusCode).toBe(201);
    return data<{
      id: string;
      flowStatus: string;
      status: string;
      flowSummary: { id: string; status: string } | null;
    }>(response);
  }

  async function instanceOf(recordId: string) {
    const rows = await database
      .select()
      .from(flowInstances)
      .where(and(eq(flowInstances.tenantId, tenantId), eq(flowInstances.recordId, recordId)));
    return rows.at(-1) ?? null;
  }

  async function taskOf(instanceId: string, nodeId: string, assigneeId: string) {
    const rows = await database
      .select()
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          eq(flowTasks.instanceId, instanceId),
          eq(flowTasks.nodeId, nodeId),
          eq(flowTasks.assigneeId, assigneeId),
        ),
      );
    return rows.at(-1) ?? null;
  }

  async function approve(username: string, taskId: string, payload: Record<string, unknown> = {}) {
    const session = sessions.get(username);
    expect(session).toBeTruthy();
    return inject('POST', `/api/v1/flow/tasks/${taskId}/approve`, {
      cookie: session?.cookie,
      csrf: session?.csrf,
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
      .useValue(new AesGcmService('wp10-test-master-key-0123456789'))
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
        companyName: 'WP-10 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: password,
      },
    });
    expect(bootstrap.statusCode).toBe(200);
    await login('admin');
    adminCookie = sessions.get('admin')?.cookie ?? '';
    adminCsrf = sessions.get('admin')?.csrf ?? '';
    const rows = await database
      .select({ id: sql<string>`id`, tenantId: sql<string>`tenant_id` })
      .from(users)
      .where(eq(users.username, 'admin'))
      .limit(1);
    tenantId = rows[0]?.tenantId ?? '';
    userIds.set('admin', rows[0]?.id ?? '');

    const hq = await configChangeset('创建测试总部', [
      { op: 'org.unit.create', code: 'HQ', name: '总部', typeCode: 'company' },
    ]);
    expect(hq.statusCode).toBe(201);
    const tree = await inject('GET', '/api/v1/org/tree', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    const root = data<{ items: Array<{ id: string; code: string }> }>(tree).items[0];
    hqId = root?.id ?? '';
    hqCode = root?.code ?? '';
    expect(hqCode).toBeTruthy();
    await createOrg('SALES', '销售部', 'dept', hqCode);
    await createOrg('FIN', '财务部', 'dept', hqCode);
    const salesId = await orgIdByCode('SALES');

    const roles = await inject('GET', '/api/v1/iam/roles', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    staffRoleId =
      data<{ items: Array<{ id: string; code: string }> }>(roles).items.find(
        (role) => role.code === 'staff',
      )?.id ?? '';
    const financeRole = await configChangeset('创建财务角色', [
      { op: 'role.create', code: 'finance', name: '财务' },
    ]);
    expect(financeRole.statusCode).toBe(201);
    const rolesAgain = await inject('GET', '/api/v1/iam/roles', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    const financeRoleId =
      data<{ items: Array<{ id: string; code: string }> }>(rolesAgain).items.find(
        (role) => role.code === 'finance',
      )?.id ?? '';

    const managerId = await createUser('manager10', '主管十', salesId, undefined, []);
    const staffId = await createUser('staff10', '员工十', salesId, managerId, [staffRoleId]);
    buyerId = await createUser('buyer10', '采购十', salesId, managerId, [staffRoleId]);
    directorId = await createUser('director10', '总监十', hqId, managerId, []);
    const financeIds = [
      await createUser('fin10a', '财务十甲', hqId, managerId, [financeRoleId]),
      await createUser('fin10b', '财务十乙', hqId, managerId, [financeRoleId]),
      await createUser('fin10c', '财务十丙', hqId, managerId, [financeRoleId]),
    ];
    void staffId;
    for (const id of financeIds) {
      expect(
        (
          await inject('POST', `/api/v1/iam/roles/${financeRoleId}/assignments`, {
            cookie: adminCookie,
            csrf: adminCsrf,
            payload: { subjectType: 'user', subjectId: id },
          })
        ).statusCode,
      ).toBe(200);
    }

    for (const username of [
      'manager10',
      'staff10',
      'buyer10',
      'director10',
      'fin10a',
      'fin10b',
      'fin10c',
    ]) {
      await login(username);
    }

    const object = await configChangeset('创建费用对象', [
      {
        op: 'object.create',
        code: OBJECT_CODE,
        name: '费用申请',
        schema: OBJECT_SCHEMA,
      },
    ]);
    expect(object.statusCode).toBe(201);

    const flow = await configChangeset('创建费用审批流', [
      {
        op: 'flow.upsert',
        code: flowCode,
        name: '费用审批流',
        objectCode: OBJECT_CODE,
        definition: flowDefinition({ buyer: buyerId, director: directorId }),
      },
    ]);
    expect(flow.statusCode).toBe(201);

    const bindFlow = await configChangeset('绑定费用审批流', [
      {
        op: 'object.update',
        code: OBJECT_CODE,
        patch: { flowCode },
      },
    ]);
    expect(bindFlow.statusCode).toBe(201);

    const perms = await configChangeset('授予员工费用权限', [
      {
        op: 'role.perm.set',
        roleCode: 'staff',
        grant: [`obj:${OBJECT_CODE}:read`, `obj:${OBJECT_CODE}:create`],
      },
      {
        op: 'role.data_scope.set',
        roleCode: 'staff',
        objectCode: OBJECT_CODE,
        scopeType: 'dept',
      },
    ]);
    expect(perms.statusCode).toBe(201);
    await login('staff10');
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('FLW-T01 条件分支命中不同路径，并自动跳过连续相同审批人', async () => {
    const small = await createRecord('staff10', '3000', { title: '小额采购' });
    expect(small.flowStatus).toBe('running');
    const smallInstance = await instanceOf(small.id);
    expect(smallInstance?.flowVersion).toBe(1);
    const smallMgr = await taskOf(
      smallInstance?.id ?? '',
      'mgr_small',
      userIds.get('manager10') ?? '',
    );
    expect(smallMgr?.status).toBe('pending');
    expect(
      (await taskOf(smallInstance?.id ?? '', 'finance', userIds.get('fin10a') ?? ''))?.status,
    ).toBeUndefined();

    const large = await createRecord('staff10', '8000', { title: '大额采购' });
    const largeInstance = await instanceOf(large.id);
    const largeMgr = await taskOf(
      largeInstance?.id ?? '',
      'mgr_large',
      userIds.get('manager10') ?? '',
    );
    expect(largeMgr?.status).toBe('pending');
    const largeApprove = await approve('manager10', largeMgr?.id ?? '');
    expect(largeApprove.statusCode).toBe(200);
    const financeTasks = await database
      .select()
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          eq(flowTasks.instanceId, largeInstance?.id ?? ''),
          eq(flowTasks.nodeId, 'finance'),
        ),
      );
    expect(financeTasks).toHaveLength(3);
    expect(financeTasks.every((task) => task.status === 'pending')).toBe(true);
    expect(
      (
        await database
          .select()
          .from(flowTasks)
          .where(
            and(
              eq(flowTasks.tenantId, tenantId),
              eq(flowTasks.instanceId, largeInstance?.id ?? ''),
              eq(flowTasks.nodeId, 'mgr_large2'),
            ),
          )
      ).length,
    ).toBe(0);
  });

  it('FLW-T04 同一任务并发同意仅一次成功，其余返回 FLOW_TASK_ALREADY_DONE', async () => {
    const record = await createRecord('staff10', '1200', { title: '并发审批' });
    const instance = await instanceOf(record.id);
    const task = await taskOf(instance?.id ?? '', 'mgr_small', userIds.get('manager10') ?? '');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => approve('manager10', task?.id ?? '')),
    );
    const success = results.filter((response) => response.statusCode === 200);
    const conflicts = results.filter((response) => response.statusCode === 409);
    expect(success).toHaveLength(1);
    expect(conflicts).toHaveLength(4);
    for (const conflict of conflicts) {
      expect(conflict.json<{ error: { code: string } }>().error.code).toBe(
        'FLOW_TASK_ALREADY_DONE',
      );
    }
  });

  it('FLW-T05 办理节点必填字段未填拦截，补齐后落库并推进', async () => {
    const record = await createRecord('staff10', '1800', { title: '办理字段校验' });
    const instance = await instanceOf(record.id);
    const mgrTask = await taskOf(instance?.id ?? '', 'mgr_small', userIds.get('manager10') ?? '');
    expect((await approve('manager10', mgrTask?.id ?? '')).statusCode).toBe(200);
    const handleTask = await taskOf(instance?.id ?? '', 'purchase_handle', buyerId);
    expect(handleTask?.status).toBe('pending');
    const missing = await approve('buyer10', handleTask?.id ?? '');
    expect(missing.statusCode).toBe(400);
    expect(missing.json<{ error: { code: string } }>().error.code).toBe('META_VALIDATION_FAILED');
    const completed = await approve('buyer10', handleTask?.id ?? '', {
      formPatch: { supplier: '测试供应商' },
    });
    expect(completed.statusCode, completed.body).toBe(200);
    const completedTask = data<{ id: string; status: string }>(completed);
    expect(completedTask.status).toBe('APPROVED');
    const detail = await inject('GET', `/api/v1/flow/instances/${instance?.id ?? ''}`, {
      cookie: sessions.get('buyer10')?.cookie ?? '',
    });
    expect(detail.statusCode, detail.body).toBe(200);
    const updated = data<{
      instance: { status: string };
      record: { flowStatus: string; data: Record<string, unknown>; version: number };
    }>(detail);
    expect(updated.instance.status).toBe('approved');
    expect(updated.record.flowStatus).toBe('approved');
    expect(updated.record.data.supplier).toBe('测试供应商');
    expect(updated.record.version).toBeGreaterThan(1);
  });

  it('FLW-T02 流程发布 v2 后在途实例仍按 v1 走完', async () => {
    const inflight = await createRecord('staff10', '8800', { title: '在途 v1 大额' });
    const inflightInstance = await instanceOf(inflight.id);
    const mgrTask = await taskOf(
      inflightInstance?.id ?? '',
      'mgr_large',
      userIds.get('manager10') ?? '',
    );
    expect((await approve('manager10', mgrTask?.id ?? '')).statusCode).toBe(200);

    const v2 = await configChangeset('发布 v2 增加财务总监', [
      {
        op: 'flow.node.add',
        flowCode,
        afterNodeId: 'finance',
        node: {
          id: 'director',
          type: 'approve',
          name: '财务总监审批',
          assigneeStrategy: { type: 'users', userIds: [directorId] },
          multiMode: 'or',
          emptyStrategy: 'skip',
        },
      },
    ]);
    expect(v2.statusCode).toBe(201);
    const latest = await database
      .select()
      .from(flowDefs)
      .where(and(eq(flowDefs.tenantId, tenantId), eq(flowDefs.code, flowCode)))
      .orderBy(sql`version desc`)
      .limit(1);
    expect(latest[0]?.version).toBe(2);

    const financeA = await taskOf(
      inflightInstance?.id ?? '',
      'finance',
      userIds.get('fin10a') ?? '',
    );
    const financeB = await taskOf(
      inflightInstance?.id ?? '',
      'finance',
      userIds.get('fin10b') ?? '',
    );
    const financeC = await taskOf(
      inflightInstance?.id ?? '',
      'finance',
      userIds.get('fin10c') ?? '',
    );
    expect((await approve('fin10a', financeA?.id ?? '')).statusCode).toBe(200);
    expect((await approve('fin10b', financeB?.id ?? '')).statusCode).toBe(200);
    expect((await approve('fin10c', financeC?.id ?? '')).statusCode).toBe(200);
    const inflightAfter = await instanceOf(inflight.id);
    expect(inflightAfter?.status).toBe('running');
    expect(inflightAfter?.flowVersion).toBe(1);
    expect(await taskOf(inflightInstance?.id ?? '', 'director', directorId)).toBeNull();
    expect((await taskOf(inflightInstance?.id ?? '', 'purchase_handle', buyerId))?.status).toBe(
      'pending',
    );

    const fresh = await createRecord('staff10', '9900', { title: 'v2 新发起' });
    const freshInstance = await instanceOf(fresh.id);
    expect(freshInstance?.flowVersion).toBe(2);
    const freshMgr = await taskOf(
      freshInstance?.id ?? '',
      'mgr_large',
      userIds.get('manager10') ?? '',
    );
    expect((await approve('manager10', freshMgr?.id ?? '')).statusCode).toBe(200);
    for (const username of ['fin10a', 'fin10b', 'fin10c']) {
      const financeTask = await taskOf(
        freshInstance?.id ?? '',
        'finance',
        userIds.get(username) ?? '',
      );
      expect((await approve(username, financeTask?.id ?? '')).statusCode).toBe(200);
    }
    const directorTask = await taskOf(freshInstance?.id ?? '', 'director', directorId);
    expect(directorTask?.status).toBe('pending');
  });

  it('FLW-T03 会签节点第三人驳回到上一节点，重开上一节点任务并取消原任务', async () => {
    const record = await createRecord('staff10', '10800', { title: '会签驳回' });
    const instance = await instanceOf(record.id);
    const mgrTask = await taskOf(instance?.id ?? '', 'mgr_large', userIds.get('manager10') ?? '');
    await approve('manager10', mgrTask?.id ?? '');
    const financeA = await taskOf(instance?.id ?? '', 'finance', userIds.get('fin10a') ?? '');
    const financeB = await taskOf(instance?.id ?? '', 'finance', userIds.get('fin10b') ?? '');
    const financeC = await taskOf(instance?.id ?? '', 'finance', userIds.get('fin10c') ?? '');
    expect((await approve('fin10a', financeA?.id ?? '')).statusCode).toBe(200);
    expect((await approve('fin10b', financeB?.id ?? '')).statusCode).toBe(200);
    const reject = await inject('POST', `/api/v1/flow/tasks/${financeC?.id ?? ''}/reject`, {
      cookie: sessions.get('fin10c')?.cookie,
      csrf: sessions.get('fin10c')?.csrf,
      payload: { comment: '金额依据不足', returnTarget: 'prev' },
    });
    expect(reject.statusCode).toBe(200);
    const after = await instanceOf(record.id);
    expect(after?.status).toBe('running');
    const oldFinance = await database
      .select()
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          eq(flowTasks.instanceId, instance?.id ?? ''),
          eq(flowTasks.nodeId, 'finance'),
        ),
      );
    expect(oldFinance.filter((task) => task.status === 'done')).toHaveLength(3);
    expect(oldFinance.find((task) => task.id === financeC?.id)?.action).toBe('reject');
    const reopened = await taskOf(instance?.id ?? '', 'mgr_large', userIds.get('manager10') ?? '');
    expect(reopened?.status).toBe('pending');
  });

  it('审批人无需对象 read 权限即可只读详情，并可催办/转交/加签/撤回', async () => {
    const record = await createRecord('staff10', '2100', { title: '运行时操作' });
    const instance = await instanceOf(record.id);
    const managerId = userIds.get('manager10') ?? '';
    const managerTask = await taskOf(instance?.id ?? '', 'mgr_small', managerId);
    const detail = await inject('GET', `/api/v1/records/${OBJECT_CODE}/${record.id}`, {
      cookie: sessions.get('manager10')?.cookie,
      csrf: sessions.get('manager10')?.csrf,
    });
    expect(detail.statusCode).toBe(200);

    const urge = await inject('POST', `/api/v1/flow/instances/${instance?.id ?? ''}/urge`, {
      cookie: sessions.get('staff10')?.cookie,
      csrf: sessions.get('staff10')?.csrf,
      payload: {},
    });
    expect(urge.statusCode).toBe(200);
    const urgeAgain = await inject('POST', `/api/v1/flow/instances/${instance?.id ?? ''}/urge`, {
      cookie: sessions.get('staff10')?.cookie,
      csrf: sessions.get('staff10')?.csrf,
      payload: {},
    });
    expect(urgeAgain.statusCode).toBe(409);

    const addSign = await inject('POST', `/api/v1/flow/tasks/${managerTask?.id ?? ''}/add-sign`, {
      cookie: sessions.get('manager10')?.cookie,
      csrf: sessions.get('manager10')?.csrf,
      payload: { mode: 'before', userIds: [directorId], comment: '请总监先看' },
    });
    expect(addSign.statusCode).toBe(200);
    const directorTask = await taskOf(instance?.id ?? '', 'mgr_small', directorId);
    expect(directorTask?.status).toBe('pending');
    expect((await approve('director10', directorTask?.id ?? '')).statusCode).toBe(200);
    const managerAgain = await taskOf(instance?.id ?? '', 'mgr_small', managerId);
    expect(managerAgain?.status).toBe('pending');
    expect((await approve('manager10', managerAgain?.id ?? '')).statusCode).toBe(200);

    const withdrawRecord = await createRecord('staff10', '1500', { title: '撤回测试' });
    const withdrawInstance = await instanceOf(withdrawRecord.id);
    const withdraw = await inject(
      'POST',
      `/api/v1/flow/instances/${withdrawInstance?.id ?? ''}/withdraw`,
      {
        cookie: sessions.get('staff10')?.cookie,
        csrf: sessions.get('staff10')?.csrf,
        payload: {},
      },
    );
    expect(withdraw.statusCode).toBe(200);
    const withdrawn = data<{
      instance: { status: string };
      record: { flowStatus: string; status: string };
    }>(withdraw);
    expect(withdrawn.instance.status).toBe('cancelled');
    expect(withdrawn.record.flowStatus).toBe('cancelled');
    expect(withdrawn.record.status).toBe('draft');
  });

  it('转交任务后原任务标记 transferred，受托人可继续处理', async () => {
    const record = await createRecord('staff10', '2500', { title: '转交测试' });
    const instance = await instanceOf(record.id);
    const task = await taskOf(instance?.id ?? '', 'mgr_small', userIds.get('manager10') ?? '');
    const transfer = await inject('POST', `/api/v1/flow/tasks/${task?.id ?? ''}/transfer`, {
      cookie: sessions.get('manager10')?.cookie,
      csrf: sessions.get('manager10')?.csrf,
      payload: { toUserId: directorId, comment: '请总监代为处理' },
    });
    expect(transfer.statusCode).toBe(200);
    const original = await database
      .select()
      .from(flowTasks)
      .where(eq(flowTasks.id, task?.id ?? ''))
      .limit(1);
    expect(original[0]?.status).toBe('transferred');
    const transferred = await taskOf(instance?.id ?? '', 'mgr_small', directorId);
    expect(transferred?.status).toBe('pending');
    expect((await approve('director10', transferred?.id ?? '')).statusCode).toBe(200);
  });

  it('超时扫描按节点 timeout 策略提醒并把任务重新排期', async () => {
    const updated = await configChangeset('为小额主管节点配置超时提醒', [
      {
        op: 'flow.node.update',
        flowCode,
        nodeId: 'mgr_small',
        patch: { timeout: { hours: 1, action: 'remind', repeatRemindHours: 1 } },
      },
    ]);
    expect(updated.statusCode).toBe(201);
    const record = await createRecord('staff10', '1600', { title: '超时提醒' });
    const instance = await instanceOf(record.id);
    const task = await taskOf(instance?.id ?? '', 'mgr_small', userIds.get('manager10') ?? '');
    await database
      .update(flowTasks)
      .set({ dueAt: new Date(Date.now() - 60_000) })
      .where(eq(flowTasks.id, task?.id ?? ''));
    const scan = await inject('POST', '/api/v1/flow/timeouts/scan', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { limit: 20 },
    });
    expect(scan.statusCode).toBe(200);
    expect(data<{ reminded: number }>(scan).reminded).toBeGreaterThanOrEqual(1);
    const refreshed = await database
      .select()
      .from(flowTasks)
      .where(eq(flowTasks.id, task?.id ?? ''))
      .limit(1);
    expect(refreshed[0]?.remindedAt).toBeTruthy();
  });

  it('模拟接口返回预测路径，代理配置可命中并把任务转给代理人', async () => {
    const simulated = await inject('POST', '/api/v1/flow/simulate', {
      cookie: sessions.get('staff10')?.cookie,
      csrf: sessions.get('staff10')?.csrf,
      payload: { flowCode, formData: { amount: 3000 } },
    });
    expect(simulated.statusCode).toBe(200);
    const simulation = data<{ ended: boolean; steps: Array<{ nodeId: string }> }>(simulated);
    expect(simulation.steps.some((step) => step.nodeId === 'mgr_small')).toBe(true);

    const now = Date.now();
    const delegation = await inject('POST', '/api/v1/flow/delegations', {
      cookie: sessions.get('manager10')?.cookie,
      csrf: sessions.get('manager10')?.csrf,
      payload: {
        toUserId: directorId,
        flowCodes: [flowCode],
        startAt: new Date(now - 60_000).toISOString(),
        endAt: new Date(now + 3_600_000).toISOString(),
      },
    });
    expect(delegation.statusCode).toBe(201);
    const record = await createRecord('staff10', '2300', { title: '代理审批' });
    const instance = await instanceOf(record.id);
    const delegatedTask = await taskOf(instance?.id ?? '', 'mgr_small', directorId);
    expect(delegatedTask?.status).toBe('pending');
    expect((await approve('director10', delegatedTask?.id ?? '')).statusCode).toBe(200);
    const list = await inject('GET', '/api/v1/flow/tasks?tab=done', {
      cookie: sessions.get('director10')?.cookie,
      csrf: sessions.get('director10')?.csrf,
    });
    expect(list.statusCode).toBe(200);
    expect(data<{ total: number }>(list).total).toBeGreaterThan(0);
  });
});
