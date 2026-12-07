import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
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
import { auditLogs } from '../src/common/db/schema/report';
import { userIdentities, users } from '../src/common/db/schema/auth';
import { flowTasks } from '../src/common/db/schema/flow';
import {
  CHANNEL_CONFIG,
  OPENCLAW_GATEWAY,
  type ChannelConfig,
  type OpenClawGateway,
} from '../src/modules/channel/channel.types';
import { NotificationService } from '../src/modules/notify/notification.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const CALLBACK_SECRET = 'wp15-callback-secret-0123456789';
const OBJECT_CODE = 'wx_approval';
const FLOW_CODE = 'wx_approval_flow';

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

function sign(body: unknown): { signature: string; timestamp: string } {
  const timestamp = String(Date.now());
  const signature = createHmac('sha256', CALLBACK_SECRET)
    .update(`${timestamp}.${JSON.stringify(body)}`)
    .digest('hex');
  return { signature, timestamp };
}

describeWithDatabase('WP-15 OpenClaw 微信扫码通道', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let adminCookie = '';
  let adminCsrf = '';
  let tenantId = '';
  let employeeId = '';
  let taskId = '';
  const sent: Array<{ to: string; text: string; accountId: string; idempotencyKey: string }> = [];

  const gateway = {
    enabled: true,
    connected: true,
    startLogin: async () => ({
      qrDataUrl: 'data:image/png;base64,d3AxNS1xcg==',
      sessionKey: 'gateway-login-1',
      status: 'pending',
    }),
    getLoginStatus: async () => ({
      linked: true,
      accountId: 'default',
      displayName: 'Atlas 测试微信',
      status: 'linked',
    }),
    sendText: async (input: {
      to: string;
      text: string;
      accountId: string;
      idempotencyKey: string;
    }) => {
      sent.push(input);
      return { messageId: `out-${sent.length}` };
    },
    onInbound: () => () => undefined,
  } satisfies OpenClawGateway;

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

  async function callback(body: unknown) {
    const { signature, timestamp } = sign(body);
    return inject('POST', '/api/v1/channels/callback/openclaw', {
      payload: body,
      headers: {
        'x-atlas-signature': signature,
        'x-atlas-timestamp': timestamp,
      },
    });
  }

  async function inbound(messageId: string, text: string) {
    return callback({
      tenantId,
      eventId: `event-${messageId}`,
      channel: 'openclaw-weixin',
      accountId: 'default',
      from: { id: 'wx_ext_001', displayName: '张三' },
      message: { id: messageId, type: 'text', text },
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

    const channelConfig: ChannelConfig = {
      gatewayUrl: undefined,
      gatewayToken: undefined,
      openclawChannel: 'openclaw-weixin',
      openclawAccountId: 'default',
      callbackSecret: CALLBACK_SECRET,
      publicBaseUrl: 'http://localhost:3000',
      h5BaseUrl: 'http://localhost:5174/m',
      bindTtlMs: 30 * 60 * 1000,
      loginTtlMs: 5 * 60 * 1000,
      pendingActionTtlMs: 30 * 60 * 1000,
      deepLinkTtlMs: 5 * 60 * 1000,
    };

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AesGcmService)
      .useValue(new AesGcmService('wp15-test-master-key-0123456789'))
      .overrideProvider(CHANNEL_CONFIG)
      .useValue(channelConfig)
      .overrideProvider(OPENCLAW_GATEWAY)
      .useValue(gateway)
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
        companyName: 'WP-15 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: 'Atlas-WP15-Password-123',
      },
    });
    expect(bootstrap.statusCode, bootstrap.body).toBe(200);
    const login = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas-WP15-Password-123' },
    });
    expect(login.statusCode).toBe(200);
    adminCookie = cookieHeader(login);
    adminCsrf = cookieValue(login, 'atlas_csrf') ?? '';

    const adminRows = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'admin'))
      .limit(1);
    tenantId = adminRows[0]?.tenantId ?? '';
    expect(tenantId).toBeTruthy();

    const hq = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '创建微信测试组织',
        autoApply: true,
        ops: [{ op: 'org.unit.create', code: 'HQ', name: '总部', typeCode: 'company' }],
      },
    });
    expect(hq.statusCode, hq.body).toBe(201);
    const tree = await inject('GET', '/api/v1/org/tree', { cookie: adminCookie });
    const root = data<{ items: Array<{ id: string; code: string }> }>(tree).items[0];
    expect(root?.id).toBeTruthy();

    const employee = await inject('POST', '/api/v1/org/users', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        username: 'wxstaff',
        name: '微信员工',
        password: 'Atlas-WP15-Staff-123',
        employeeNo: 'E1001',
        phone: '13800000001',
        employments: [{ orgUnitId: root?.id, isPrimary: true }],
      },
    });
    expect(employee.statusCode, employee.body).toBe(201);
    employeeId = data<{ id: string }>(employee).id;
    await database
      .update(users)
      .set({ mustChangePassword: false })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, employeeId)));

    const config = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '创建微信审批对象与流程',
        autoApply: true,
        ops: [
          {
            op: 'object.create',
            code: OBJECT_CODE,
            name: '微信审批测试',
            schema: {
              titleTemplate: '{title}',
              primaryField: 'title',
              fields: [{ code: 'title', name: '标题', type: 'text', required: true }],
              layout: { groups: [{ id: 'g1', title: '基本信息', columns: 1, items: ['title'] }] },
            },
          },
          {
            op: 'object.update',
            code: OBJECT_CODE,
            patch: { flowCode: FLOW_CODE },
          },
          {
            op: 'flow.upsert',
            code: FLOW_CODE,
            name: '微信审批流程',
            objectCode: OBJECT_CODE,
            definition: {
              root: {
                id: 'start',
                type: 'start',
                name: '发起',
                allowedStarters: { mode: 'all' },
                next: {
                  id: 'approve',
                  type: 'approve',
                  name: '微信审批',
                  assigneeStrategy: { type: 'users', userIds: [employeeId] },
                  multiMode: 'or',
                  next: { id: 'end', type: 'end', name: '结束' },
                },
              },
            },
          },
        ],
      },
    });
    expect(config.statusCode, config.body).toBe(201);

    const record = await inject('POST', `/api/v1/records/${OBJECT_CODE}`, {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { data: { title: '微信报销单' }, submit: true },
    });
    expect(record.statusCode, record.body).toBe(201);
    const tasks = await database
      .select()
      .from(flowTasks)
      .where(and(eq(flowTasks.tenantId, tenantId), eq(flowTasks.assigneeId, employeeId)));
    taskId = tasks[0]?.id ?? '';
    expect(taskId).toBeTruthy();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('管理员发起扫码并在 Gateway 确认后写入租户级账户', async () => {
    const start = await inject('POST', '/api/v1/channels/clawbot/bind/start', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(start.statusCode, start.body).toBe(201);
    const body = data<{ sessionId: string; status: string; qrDataUrl: string }>(start);
    expect(body.status).toBe('pending');
    expect(body.qrDataUrl).toContain('data:image/png');

    const status = await inject(
      'GET',
      `/api/v1/channels/clawbot/bind/status?sessionId=${body.sessionId}`,
      { cookie: adminCookie },
    );
    expect(status.statusCode, status.body).toBe(200);
    expect(data<{ status: string }>(status).status).toBe('confirmed');

    const channelStatus = await inject('GET', '/api/v1/channels/status', {
      cookie: adminCookie,
    });
    expect(channelStatus.statusCode).toBe(200);
    const view = data<{
      enabled: boolean;
      accounts: Array<{ accountId: string }>;
    }>(channelStatus);
    expect(view.enabled).toBe(true);
    expect(view.accounts[0]?.accountId).toBe('default');
  });

  it('未绑定员工首次私信引导绑定，回复工号手机号后写入身份', async () => {
    const hello = await inbound('msg-001', '你好');
    expect(hello.statusCode, hello.body).toBe(202);
    expect(sent[0]?.text).toContain('尚未绑定 Atlas 账号');
    expect(sent[0]?.text).toContain('绑定 工号 手机号');

    const bind = await inbound('msg-002', '绑定 E1001 13800000001');
    expect(bind.statusCode, bind.body).toBe(202);
    expect(sent.at(-1)?.text).toContain('绑定成功');
    expect(sent.at(-1)?.text).toContain('微信员工');

    const identities = await database
      .select()
      .from(userIdentities)
      .where(
        and(
          eq(userIdentities.tenantId, tenantId),
          eq(userIdentities.channelType, 'wechat_clawbot'),
          eq(userIdentities.status, 'active'),
        ),
      );
    expect(identities).toHaveLength(1);
    expect(identities[0]?.userId).toBe(employeeId);
  });

  it('通知适配器下发数字快捷回复与 H5 短链', async () => {
    const notifications = app.get(NotificationService);
    await notifications.publish({
      tenantId,
      userIds: [employeeId],
      category: 'todo',
      title: '你有一条审批待办',
      body: '微信报销单等待审批',
      target: { targetType: 'task', id: taskId },
    });
    const cardText = sent.at(-1)?.text ?? '';
    expect(cardText).toContain('你有一条审批待办');
    expect(cardText).toContain('回复 1 同意');
    expect(cardText).toContain('/api/v1/channels/h5/');
  });

  it('H5 短链一次性换取 h5 会话并跳转详情', async () => {
    const text = sent.map((item) => item.text).join('\n');
    const match = text.match(/http:\/\/localhost:3000(\/api\/v1\/channels\/h5\/[A-Za-z0-9_-]+)/);
    expect(match?.[1]).toBeTruthy();
    const first = await inject('GET', match?.[1] ?? '');
    expect(first.statusCode, first.body).toBe(302);
    expect(first.headers.location).toContain('/m/#/open?targetType=task');
    expect(cookieHeader(first)).toContain('atlas_sid=');
    const second = await inject('GET', match?.[1] ?? '');
    expect(second.statusCode).toBe(410);
  });

  it('回复 1 只执行一次审批并写审计，重复回复被拒绝', async () => {
    const approve = await inbound('msg-003', '1');
    expect(approve.statusCode, approve.body).toBe(202);
    expect(sent.at(-1)?.text).toContain('已同意该审批任务');

    const tasks = await database.select().from(flowTasks).where(eq(flowTasks.id, taskId));
    expect(tasks[0]?.status).toBe('done');

    const auditRows = await database
      .select({ value: sql<number>`count(*)::int` })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, tenantId),
          eq(auditLogs.userId, employeeId),
          eq(auditLogs.action, 'flow.task.approve'),
        ),
      );
    expect(auditRows[0]?.value).toBe(1);

    const repeat = await inbound('msg-004', '1');
    expect(repeat.statusCode, repeat.body).toBe(202);
    expect(sent.at(-1)?.text).toMatch(/没有可处理的待办|已处理/);
    const after = await database
      .select({ value: sql<number>`count(*)::int` })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, tenantId),
          eq(auditLogs.userId, employeeId),
          eq(auditLogs.action, 'flow.task.approve'),
        ),
      );
    expect(after[0]?.value).toBe(1);
  });

  it('伪造回调签名被拒绝且不产生消息', async () => {
    const body = {
      tenantId,
      accountId: 'default',
      from: { id: 'wx_ext_001' },
      message: { id: 'msg-bad', type: 'text', text: '待办' },
    };
    const response = await inject('POST', '/api/v1/channels/callback/openclaw', {
      payload: body,
      headers: {
        'x-atlas-signature': '0'.repeat(64),
        'x-atlas-timestamp': String(Date.now()),
      },
    });
    expect(response.statusCode).toBe(401);
  });

  it('非配置管理员不能读取通道状态', async () => {
    const staffLogin = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'wxstaff', password: 'Atlas-WP15-Staff-123' },
    });
    expect(staffLogin.statusCode).toBe(200);
    const status = await inject('GET', '/api/v1/channels/status', {
      cookie: cookieHeader(staffLogin),
    });
    expect(status.statusCode).toBe(403);
  });
});
