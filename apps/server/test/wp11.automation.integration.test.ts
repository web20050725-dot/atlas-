import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { AesGcmService } from '../src/common/security/aes-gcm.service';
import { users } from '../src/common/db/schema/auth';
import { automationRuns, domainEvents, notifications } from '../src/common/db/schema/automation';
import { records } from '../src/common/db/schema/meta';
import { AutomationService } from '../src/modules/automation/automation.service';
import { OutboxDispatcher } from '../src/modules/automation/outbox.dispatcher';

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

const OBJECTS: Record<string, Record<string, unknown>> = {
  work_order: {
    titleTemplate: '{title}',
    primaryField: 'title',
    fields: [
      { code: 'title', name: '工单', type: 'text', required: true },
      { code: 'plan_qty', name: '计划数量', type: 'number', required: true },
      { code: 'completed_qty', name: '完成数量', type: 'number', required: true },
      { code: 'peer_id', name: '关联记录', type: 'text' },
    ],
    stateMachine: {
      initial: 'in_progress',
      states: [
        { code: 'in_progress', label: '执行中', color: 'blue' },
        { code: 'completed', label: '已完工', color: 'green' },
      ],
      transitions: [{ code: 'complete', label: '完工', from: ['in_progress'], to: 'completed' }],
    },
  },
  production_report: {
    titleTemplate: '{report_no}',
    primaryField: 'report_no',
    fields: [
      { code: 'report_no', name: '报工单号', type: 'text', required: true },
      { code: 'work_order_id', name: '工单', type: 'text', required: true },
      { code: 'good_qty', name: '合格数', type: 'number', required: true },
      { code: 'bad_qty', name: '不良数', type: 'number', required: true },
      { code: 'peer_id', name: '关联记录', type: 'text' },
    ],
  },
  quality_issue: {
    titleTemplate: '{title}',
    primaryField: 'title',
    fields: [
      { code: 'title', name: '异常标题', type: 'text', required: true },
      { code: 'defect_qty', name: '不良数量', type: 'number' },
      { code: 'source_report_id', name: '来源报工', type: 'text' },
    ],
  },
  loop_a: {
    titleTemplate: '{title}',
    primaryField: 'title',
    fields: [
      { code: 'title', name: '标题', type: 'text', required: true },
      { code: 'bump', name: '计数', type: 'number', required: true },
      { code: 'peer_id', name: '对端', type: 'text' },
    ],
  },
  loop_b: {
    titleTemplate: '{title}',
    primaryField: 'title',
    fields: [
      { code: 'title', name: '标题', type: 'text', required: true },
      { code: 'bump', name: '计数', type: 'number', required: true },
      { code: 'peer_id', name: '对端', type: 'text' },
    ],
  },
  auto_fail: {
    titleTemplate: '{title}',
    primaryField: 'title',
    fields: [{ code: 'title', name: '标题', type: 'text', required: true }],
  },
  schedule_task: {
    titleTemplate: '{title}',
    primaryField: 'title',
    fields: [{ code: 'title', name: '标题', type: 'text', required: true }],
  },
};

function objectOps(): unknown[] {
  return Object.entries(OBJECTS).map(([code, schema]) => ({
    op: 'object.create',
    code,
    name: code,
    schema,
  }));
}

function automationOps(adminId: string): unknown[] {
  return [
    {
      op: 'automation.upsert',
      code: 'prod_report_to_work_order',
      name: '报工累加工单并自动完工',
      triggerType: 'record.created',
      triggerConfig: { objectCode: 'production_report' },
      actions: [
        {
          type: 'record.increment',
          objectCode: 'work_order',
          match: { field: 'id', value: '{{trigger.data.work_order_id}}' },
          field: 'completed_qty',
          by: '{{trigger.data.good_qty}}',
        },
        {
          type: 'record.transition',
          objectCode: 'work_order',
          match: { field: 'id', value: '{{trigger.data.work_order_id}}' },
          action: 'complete',
          when: {
            logic: 'and',
            conditions: [
              { op: 'gte', field: 'completed_qty', value: 1000 },
              { op: 'eq', field: 'status', value: 'in_progress' },
            ],
          },
        },
      ],
      enabled: true,
    },
    {
      op: 'automation.upsert',
      code: 'prod_report_quality',
      name: '不良报工生成质量异常',
      triggerType: 'record.created',
      triggerConfig: { objectCode: 'production_report' },
      conditionAst: { op: 'gt', field: 'bad_qty', value: 0 },
      actions: [
        {
          type: 'record.create',
          objectCode: 'quality_issue',
          data: {
            title: '质量异常 {{trigger.data.report_no}}',
            defect_qty: '{{trigger.data.bad_qty}}',
            source_report_id: '{{trigger.recordId}}',
          },
        },
        {
          type: 'notify.send',
          category: 'todo',
          title: '质量异常待处理',
          body: '报工单 {{trigger.data.report_no}} 检出不良 {{trigger.data.bad_qty}} 件',
          recipients: [{ type: 'role', roleCode: 'qc' }],
          target: { targetType: 'record', id: '{{actions.0.id}}' },
        },
      ],
      enabled: true,
    },
    {
      op: 'automation.upsert',
      code: 'loop_a_to_b',
      name: '环路 A → B',
      triggerType: 'record.updated',
      triggerConfig: { objectCode: 'loop_a', watchFields: ['bump'] },
      actions: [
        {
          type: 'record.increment',
          objectCode: 'loop_b',
          recordId: '{{trigger.data.peer_id}}',
          field: 'bump',
          by: 1,
        },
      ],
      enabled: true,
    },
    {
      op: 'automation.upsert',
      code: 'loop_b_to_a',
      name: '环路 B → A',
      triggerType: 'record.updated',
      triggerConfig: { objectCode: 'loop_b', watchFields: ['bump'] },
      actions: [
        {
          type: 'record.increment',
          objectCode: 'loop_a',
          recordId: '{{trigger.data.peer_id}}',
          field: 'bump',
          by: 1,
        },
      ],
      enabled: true,
    },
    {
      op: 'automation.upsert',
      code: 'auto_fail_plugin',
      name: '故意失败的插件动作',
      triggerType: 'record.created',
      triggerConfig: { objectCode: 'auto_fail' },
      actions: [
        {
          type: 'notify.send',
          category: 'system',
          title: '失败前通知',
          body: '这条通知只应落库一次',
          recipients: [{ type: 'user', userId: adminId }],
        },
        { type: 'plugin.invoke', plugin: 'inventory', action: 'noop' },
      ],
      enabled: true,
    },
    {
      op: 'automation.upsert',
      code: 'mes_webhook_notify',
      name: 'MES Webhook 通知',
      triggerType: 'webhook',
      triggerConfig: { hookKey: 'mes_hook', secretRef: 'ATLAS_WEBHOOK_SECRET' },
      actions: [
        {
          type: 'notify.send',
          category: 'system',
          title: 'MES 停机告警',
          body: '设备 {{trigger.payload.body.device_code}} 停机',
          recipients: [{ type: 'user', userId: adminId }],
        },
      ],
      enabled: true,
    },
    {
      op: 'automation.upsert',
      code: 'daily_schedule',
      name: '每日定时通知',
      triggerType: 'schedule',
      triggerConfig: { cron: '* * * * *', timezone: 'Asia/Shanghai' },
      actions: [
        {
          type: 'notify.send',
          category: 'system',
          title: '定时任务触发',
          body: '定时扫描在 {{trigger.scheduledMinute}} 执行',
          recipients: [{ type: 'user', userId: adminId }],
        },
      ],
      enabled: true,
    },
    {
      op: 'automation.upsert',
      code: 'daily_record_schedule',
      name: '逐条定时任务',
      triggerType: 'schedule',
      triggerConfig: {
        cron: '* * * * *',
        timezone: 'Asia/Shanghai',
        queryObject: 'schedule_task',
      },
      actions: [
        {
          type: 'notify.send',
          category: 'system',
          title: '逐条定时任务',
          body: '记录 {{trigger.recordId}} 到期',
          recipients: [{ type: 'user', userId: adminId }],
        },
      ],
      enabled: true,
    },
  ];
}

describeWithDatabase('WP-11 Worker 与自动化引擎', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let automation: AutomationService;
  let dispatcher: OutboxDispatcher;
  let adminId = '';
  let tenantId = '';
  let adminCookie = '';
  let adminCsrf = '';
  const password = 'Atlas12345';
  const scheduleNow = new Date('2026-12-08T10:00:30.000Z');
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
      { op: 'org.unit.create', code, name, typeCode, ...(parentCode ? { parentCode } : {}) },
    ]);
    expect(response.statusCode).toBe(201);
  }

  async function orgIdByCode(code: string): Promise<string> {
    const response = await inject('GET', '/api/v1/org/tree', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    const flat: Array<{ id: string; code: string }> = [];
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

  async function createUser(username: string, name: string, orgUnitId: string): Promise<string> {
    const response = await inject('POST', '/api/v1/org/users', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        username,
        name,
        password,
        roleIds: [],
        employments: [{ orgUnitId, isPrimary: true }],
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

  async function createRecord(objectCode: string, recordData: Record<string, unknown>) {
    const response = await inject('POST', `/api/v1/records/${objectCode}`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { data: recordData },
    });
    if (response.statusCode !== 201) {
      console.error('CREATE RECORD', objectCode, response.statusCode, response.body);
    }
    expect(response.statusCode).toBe(201);
    return data<{ id: string; status: string }>(response);
  }

  async function createdEvent(recordId: string) {
    const rows = await database
      .select()
      .from(domainEvents)
      .where(
        and(
          eq(domainEvents.tenantId, tenantId),
          eq(domainEvents.aggregateId, recordId),
          eq(domainEvents.eventType, 'record.created'),
        ),
      )
      .orderBy(desc(domainEvents.createdAt))
      .limit(1);
    expect(rows[0]).toBeTruthy();
    return rows[0]!;
  }

  async function recordRow(objectCode: string, recordId: string) {
    const rows = await database
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, objectCode),
          eq(records.id, recordId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async function automationId(code: string): Promise<string> {
    const response = await inject('GET', '/api/v1/automations', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(response.statusCode).toBe(200);
    const items = data<{ items: Array<{ id: string; code: string }> }>(response).items;
    return items.find((item) => item.code === code)?.id ?? '';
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
      .useValue(new AesGcmService('wp11-test-master-key-0123456789'))
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    automation = moduleRef.get(AutomationService);
    dispatcher = moduleRef.get(OutboxDispatcher);

    const bootstrap = await inject('POST', '/api/v1/system/bootstrap', {
      payload: {
        companyName: 'WP-11 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: password,
      },
    });
    expect(bootstrap.statusCode).toBe(200);
    const login = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password },
    });
    expect(login.statusCode).toBe(200);
    adminCookie = cookieHeader(login);
    adminCsrf = cookieValue(login, 'atlas_csrf') ?? '';

    const admins = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'admin'))
      .limit(1);
    adminId = admins[0]?.id ?? '';
    tenantId = admins[0]?.tenantId ?? '';
    userIds.set('admin', adminId);

    const hq = await configChangeset('创建总部', [
      { op: 'org.unit.create', code: 'HQ', name: '总部', typeCode: 'company' },
    ]);
    expect(hq.statusCode).toBe(201);
    const tree = await inject('GET', '/api/v1/org/tree', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    const root = data<{ items: Array<{ code: string }> }>(tree).items[0];
    expect(root?.code).toBeTruthy();
    await createOrg('PROD', '生产部', 'dept', root?.code);
    const prodId = await orgIdByCode('PROD');

    const role = await configChangeset('创建质检角色', [
      { op: 'role.create', code: 'qc', name: '质检员' },
    ]);
    expect(role.statusCode).toBe(201);
    const qcId = await createUser('qc11', '质检十一', prodId);
    const roles = await inject('GET', '/api/v1/iam/roles', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    const qcRoleId =
      data<{ items: Array<{ id: string; code: string }> }>(roles).items.find(
        (item) => item.code === 'qc',
      )?.id ?? '';
    const assignment = await inject('POST', `/api/v1/iam/roles/${qcRoleId}/assignments`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { subjectType: 'user', subjectId: qcId },
    });
    expect(assignment.statusCode).toBe(200);

    const objects = await configChangeset('创建自动化测试对象', objectOps());
    expect(objects.statusCode).toBe(201);
    const automations = await configChangeset('创建自动化规则', automationOps(adminId));
    expect(automations.statusCode).toBe(201);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('MFG-T01 10 条并发报工精确累加至 1000 并自动完工', async () => {
    const workOrder = await createRecord('work_order', {
      title: '并发测试工单',
      plan_qty: 1000,
      completed_qty: 0,
    });
    const reports = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        createRecord('production_report', {
          report_no: `R-${Date.now()}-${index}`,
          work_order_id: workOrder.id,
          good_qty: 100,
          bad_qty: 0,
        }),
      ),
    );
    const events = await Promise.all(reports.map((report) => createdEvent(report.id)));
    await Promise.all(events.map((event) => automation.handleEvent(event)));

    const row = await recordRow('work_order', workOrder.id);
    expect(row).toBeTruthy();
    expect(Number((row?.data as Record<string, unknown>).completed_qty)).toBe(1000);
    expect(row?.status).toBe('completed');
  });

  it('MFG-T02 同一报工事件重复投递只累加一次', async () => {
    const workOrder = await createRecord('work_order', {
      title: '幂等测试工单',
      plan_qty: 1000,
      completed_qty: 0,
    });
    const report = await createRecord('production_report', {
      report_no: `IDEM-${Date.now()}`,
      work_order_id: workOrder.id,
      good_qty: 100,
      bad_qty: 0,
    });
    const event = await createdEvent(report.id);
    const first = await automation.handleEvent(event);
    const second = await automation.handleEvent(event);
    expect(first.succeeded).toBeGreaterThan(0);
    expect(second.succeeded).toBe(0);
    expect(second.failed).toBe(0);

    const row = await recordRow('work_order', workOrder.id);
    expect(Number((row?.data as Record<string, unknown>).completed_qty)).toBe(100);
  });

  it('MFG-T03 不良报工自动创建质量异常并通知质检员', async () => {
    const workOrder = await createRecord('work_order', {
      title: '质量测试工单',
      plan_qty: 1000,
      completed_qty: 0,
    });
    const reportNo = `Q-${Date.now()}`;
    const report = await createRecord('production_report', {
      report_no: reportNo,
      work_order_id: workOrder.id,
      good_qty: 90,
      bad_qty: 10,
    });
    await automation.handleEvent(await createdEvent(report.id));

    const issues = await database
      .select()
      .from(records)
      .where(and(eq(records.tenantId, tenantId), eq(records.objectCode, 'quality_issue')));
    const issue = issues.find(
      (row) => (row.data as Record<string, unknown>).source_report_id === report.id,
    );
    expect(issue).toBeTruthy();
    expect(issue?.title).toContain(reportNo);

    const qcId = userIds.get('qc11') ?? '';
    const notificationRows = await database
      .select()
      .from(notifications)
      .where(eq(notifications.tenantId, tenantId));
    expect(
      notificationRows.some(
        (row) => row.userId === qcId && row.category === 'todo' && row.title === '质量异常待处理',
      ),
    ).toBe(true);
  });

  it('MFG-T04 双规则环路在第 5 层熔断并告警', async () => {
    const a = await createRecord('loop_a', { title: '环路 A', bump: 0 });
    const b = await createRecord('loop_b', { title: '环路 B', bump: 0 });
    const aRow = await recordRow('loop_a', a.id);
    const bRow = await recordRow('loop_b', b.id);
    await database
      .update(records)
      .set({ data: { ...(aRow?.data as Record<string, unknown>), peer_id: b.id } })
      .where(eq(records.id, a.id));
    await database
      .update(records)
      .set({ data: { ...(bRow?.data as Record<string, unknown>), peer_id: a.id } })
      .where(eq(records.id, b.id));

    const [seed] = await database
      .insert(domainEvents)
      .values({
        tenantId,
        eventType: 'record.updated',
        aggregateType: 'record',
        aggregateId: a.id,
        payload: {
          objectCode: 'loop_a',
          recordId: a.id,
          before: { bump: 0 },
          after: { bump: 0 },
          data: { ...(aRow?.data as Record<string, unknown>), peer_id: b.id },
        },
        depth: 0,
      })
      .returning();
    expect(seed).toBeTruthy();

    const processed = new Set<string>();
    for (let round = 0; round < 20; round += 1) {
      const rows = await database
        .select()
        .from(domainEvents)
        .where(
          and(
            eq(domainEvents.tenantId, tenantId),
            eq(domainEvents.eventType, 'record.updated'),
            inArray(domainEvents.aggregateId, [a.id, b.id]),
          ),
        )
        .orderBy(domainEvents.createdAt);
      const next = rows.find((row) => !processed.has(row.id));
      if (!next) break;
      processed.add(next.id);
      await automation.handleEvent(next);
    }

    const failed = await database
      .select()
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.tenantId, tenantId),
          eq(automationRuns.status, 'failed'),
          eq(automationRuns.errorMessage, 'AUTO_LOOP_DETECTED'),
        ),
      );
    expect(failed.length).toBeGreaterThan(0);

    const alerts = await database
      .select()
      .from(notifications)
      .where(eq(notifications.tenantId, tenantId));
    expect(
      alerts.some(
        (row) =>
          row.userId === adminId && row.category === 'system' && row.title.includes('死循环'),
      ),
    ).toBe(true);
  });

  it('Webhook 触发器验签、入库并通知', async () => {
    process.env.ATLAS_WEBHOOK_SECRET = 'wp11-webhook-secret';
    const body = { device_code: 'CNC-01', adminId };
    const signature = (await import('node:crypto'))
      .createHmac('sha256', 'wp11-webhook-secret')
      .update(JSON.stringify(body))
      .digest('hex');
    const response = await inject('POST', '/api/v1/webhooks/in/mes_hook', {
      payload: body,
      headers: { 'x-atlas-signature': signature },
    });
    expect(response.statusCode).toBe(202);

    const rows = await database
      .select()
      .from(domainEvents)
      .where(
        and(eq(domainEvents.tenantId, tenantId), eq(domainEvents.eventType, 'automation.webhook')),
      )
      .orderBy(desc(domainEvents.createdAt))
      .limit(1);
    expect(rows[0]).toBeTruthy();
    await automation.handleEvent(rows[0]!);
    const notificationRows = await database
      .select()
      .from(notifications)
      .where(eq(notifications.tenantId, tenantId));
    expect(notificationRows.some((row) => row.title === 'MES 停机告警')).toBe(true);
  });

  it('定时触发器扫描并执行通知动作', async () => {
    const scheduleId = await automationId('daily_schedule');
    expect(scheduleId).toBeTruthy();
    const created = await automation.scanSchedules(scheduleNow);
    expect(created).toBeGreaterThan(0);
    const rows = await database
      .select()
      .from(domainEvents)
      .where(
        and(
          eq(domainEvents.tenantId, tenantId),
          eq(domainEvents.eventType, 'automation.schedule'),
          sql`${domainEvents.payload} ->> 'automationId' = ${scheduleId}`,
        ),
      )
      .orderBy(desc(domainEvents.createdAt))
      .limit(1);
    expect(rows[0]).toBeTruthy();
    await automation.handleEvent(rows[0]!);
    const scheduleRun = await database
      .select()
      .from(automationRuns)
      .where(
        and(eq(automationRuns.tenantId, tenantId), eq(automationRuns.automationId, scheduleId!)),
      )
      .orderBy(desc(automationRuns.startedAt))
      .limit(1);
    expect(scheduleRun[0]?.idempotencyKey.startsWith('sched:')).toBe(true);
    await automation.handleEvent(rows[0]!);
    const notificationRows = await database
      .select()
      .from(notifications)
      .where(eq(notifications.tenantId, tenantId));
    expect(notificationRows.filter((row) => row.title === '定时任务触发')).toHaveLength(1);
  });

  it('定时查询对象按记录逐条生成事件且同分钟不重复', async () => {
    const first = await createRecord('schedule_task', { title: '定时记录 A' });
    const second = await createRecord('schedule_task', { title: '定时记录 B' });
    const scheduleId = await automationId('daily_record_schedule');
    expect(scheduleId).toBeTruthy();

    const created = await automation.scanSchedules(scheduleNow);
    expect(created).toBeGreaterThanOrEqual(2);
    const rows = await database
      .select()
      .from(domainEvents)
      .where(
        and(
          eq(domainEvents.tenantId, tenantId),
          eq(domainEvents.eventType, 'automation.schedule'),
          sql`${domainEvents.payload} ->> 'automationId' = ${scheduleId}`,
        ),
      );
    const recordIds = rows
      .map((row) => row.payload.recordId)
      .filter((id): id is string => typeof id === 'string');
    expect(recordIds).toEqual(expect.arrayContaining([first.id, second.id]));

    for (const row of rows) await automation.handleEvent(row);
    const notificationRows = await database
      .select()
      .from(notifications)
      .where(eq(notifications.tenantId, tenantId));
    expect(notificationRows.filter((row) => row.title === '逐条定时任务')).toHaveLength(2);

    const again = await automation.scanSchedules(scheduleNow);
    expect(again).toBe(0);
  });

  it('执行日志、失败重试与发件箱投递可用', async () => {
    const record = await createRecord('auto_fail', { title: '失败动作' });
    await automation.handleEvent(await createdEvent(record.id));
    const failAutomationId = await automationId('auto_fail_plugin');
    const runsResponse = await inject('GET', `/api/v1/automations/${failAutomationId}/runs`, {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(runsResponse.statusCode).toBe(200);
    const runs = data<{ items: Array<{ id: string; status: string }> }>(runsResponse).items;
    const failedRun = runs.find((run) => run.status === 'failed');
    expect(failedRun).toBeTruthy();

    const beforeRetry = await database
      .select()
      .from(notifications)
      .where(and(eq(notifications.tenantId, tenantId), eq(notifications.title, '失败前通知')));
    expect(beforeRetry).toHaveLength(1);

    const retry = await inject('POST', `/api/v1/automations/runs/${failedRun?.id}/retry`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {},
    });
    expect(retry.statusCode).toBe(200);
    expect(data<{ run: { status: string } }>(retry).run.status).toBe('failed');
    const afterRetry = await database
      .select()
      .from(notifications)
      .where(and(eq(notifications.tenantId, tenantId), eq(notifications.title, '失败前通知')));
    expect(afterRetry).toHaveLength(1);

    const pending = await database
      .select({ id: domainEvents.id })
      .from(domainEvents)
      .where(and(eq(domainEvents.tenantId, tenantId), isNull(domainEvents.dispatchedAt)))
      .limit(100);
    expect(pending.length).toBeGreaterThan(0);
    const enqueued: string[] = [];
    const count = await dispatcher.dispatchPending(
      { enqueue: async (eventId: string) => void enqueued.push(eventId) },
      100,
    );
    expect(count).toBeGreaterThan(0);
    expect(enqueued.length).toBeGreaterThan(0);
    const stillPending = await database
      .select({ id: domainEvents.id })
      .from(domainEvents)
      .where(and(eq(domainEvents.tenantId, tenantId), isNull(domainEvents.dispatchedAt)));
    expect(stillPending.length).toBeLessThan(pending.length);
  });
});
