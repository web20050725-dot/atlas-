import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { AesGcmService } from '../src/common/security/aes-gcm.service';
import { userIdentities, users } from '../src/common/db/schema/auth';
import {
  notificationDeliveries,
  notificationPreferences,
  notifications,
} from '../src/common/db/schema/automation';
import { NotificationService } from '../src/modules/notify/notification.service';
import {
  NOTIFICATION_CHANNEL_ADAPTERS,
  type NotificationChannelAdapter,
} from '../src/modules/notify/notification.types';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const password = 'Atlas-WP12-Password-123';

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

const adapterCalls: string[] = [];
let wechatShouldFail = false;
const adapters: NotificationChannelAdapter[] = [
  {
    channelType: 'wechat_clawbot',
    enabled: true,
    async send(message) {
      adapterCalls.push(`wechat:${message.title}`);
      if (wechatShouldFail) throw new Error('wechat channel unavailable');
    },
  },
  {
    channelType: 'wecom',
    enabled: true,
    async send(message) {
      adapterCalls.push(`wecom:${message.title}`);
    },
  },
];

const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('WP-12 通知中心与多通道路由', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let notificationService: NotificationService;
  let adminCookie = '';
  let adminCsrf = '';
  let adminId = '';
  let plainUserId = '';
  let tenantId = '';

  async function inject(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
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

  async function resetNotificationData() {
    await database.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await database
      .delete(notificationPreferences)
      .where(eq(notificationPreferences.tenantId, tenantId));
    await database.delete(userIdentities).where(eq(userIdentities.tenantId, tenantId));
    adapterCalls.length = 0;
    wechatShouldFail = false;
  }

  async function bindChannel(channelType: string, externalId: string) {
    await database.insert(userIdentities).values({
      tenantId,
      userId: adminId,
      channelType,
      externalId,
      accountId: 'wp12-test',
      status: 'active',
    });
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    database = createDatabase(databaseUrl).db;
    await database.execute('truncate table tenants cascade');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AesGcmService)
      .useValue(new AesGcmService('wp12-test-master-key-0123456789'))
      .overrideProvider(NOTIFICATION_CHANNEL_ADAPTERS)
      .useValue(adapters)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    notificationService = moduleRef.get(NotificationService);

    const bootstrap = await inject('POST', '/api/v1/system/bootstrap', {
      payload: {
        companyName: 'WP-12 测试企业',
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
    expect(adminId).toBeTruthy();
    expect(tenantId).toBeTruthy();

    const [plain] = await database
      .insert(users)
      .values({
        tenantId,
        username: 'plain12',
        name: '普通员工',
        passwordHash: 'not-a-real-password-hash',
        mustChangePassword: false,
      })
      .returning({ id: users.id });
    plainUserId = plain?.id ?? '';
    expect(plainUserId).toBeTruthy();
  });

  beforeEach(async () => {
    await resetNotificationData();
  });

  afterAll(async () => {
    await app.close();
  });

  it('NOT-T01 站内通知列表、未读汇总与已读闭环', async () => {
    const todo = await notificationService.publish({
      tenantId,
      userIds: [adminId],
      category: 'todo',
      title: '待办通知',
      body: '请处理工单',
    });
    const flow = await notificationService.publish({
      tenantId,
      userIds: [adminId],
      category: 'flow',
      title: '流程通过',
      body: '报销已通过',
    });
    const record = await notificationService.publish({
      tenantId,
      userIds: [adminId],
      category: 'record',
      title: '记录变更',
      body: '工单状态已更新',
    });
    expect(todo.notificationIds).toHaveLength(1);
    expect(flow.notificationIds).toHaveLength(1);
    expect(record.notificationIds).toHaveLength(1);

    const list = await inject('GET', '/api/v1/notifications?pageSize=10', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(list.statusCode).toBe(200);
    const listData = data<{
      items: Array<{ id: string; title: string; isRead: boolean }>;
      total: number;
    }>(list);
    expect(listData.total).toBe(3);
    expect(listData.items.map((item) => item.title).sort()).toEqual(
      ['记录变更', '待办通知', '流程通过'].sort(),
    );

    const unread = await inject('GET', '/api/v1/notifications/unread-count', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(unread.statusCode).toBe(200);
    expect(data<{ unread: number; todo: number }>(unread)).toEqual({ unread: 3, todo: 1 });

    const unreadOnly = await inject('GET', '/api/v1/notifications?unreadOnly=true', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(data<{ total: number }>(unreadOnly).total).toBe(3);

    const first = listData.items[0]!;
    const read = await inject('POST', `/api/v1/notifications/${first.id}/read`, {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(read.statusCode).toBe(200);
    const readData = data<{ id: string; isRead: boolean; readAt: string }>(read);
    expect(readData.id).toBe(first.id);
    expect(readData.isRead).toBe(true);
    expect(readData.readAt).toBeTruthy();

    const readAgain = await inject('POST', `/api/v1/notifications/${first.id}/read`, {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(readAgain.statusCode).toBe(200);
    expect(data<{ readAt: string }>(readAgain).readAt).toBe(readData.readAt);

    const afterOne = await inject('GET', '/api/v1/notifications/unread-count', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(data<{ unread: number }>(afterOne).unread).toBe(2);

    const all = await inject('POST', '/api/v1/notifications/read-all', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(all.statusCode).toBe(200);
    expect(data<{ updated: number }>(all).updated).toBe(2);
    const afterAll = await inject('GET', '/api/v1/notifications/unread-count', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(data<{ unread: number; todo: number }>(afterAll)).toEqual({ unread: 0, todo: 0 });
  });

  it('NOT-T02 个人通道偏好与免打扰配置可持久化', async () => {
    const defaults = await inject('GET', '/api/v1/notifications/preferences', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(defaults.statusCode).toBe(200);
    const initial = data<{
      channelPriority: string[];
      dndEnabled: boolean;
      dndStart: string;
      dndEnd: string;
      guidePush: boolean;
    }>(defaults);
    expect(initial.channelPriority[0]).toBe('wechat_clawbot');
    expect(initial.dndStart).toBe('22:00');
    expect(initial.dndEnd).toBe('07:30');

    const update = await inject('PUT', '/api/v1/notifications/preferences', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        channelPriority: ['wecom', 'wechat_clawbot'],
        dndEnabled: false,
        dndStart: '23:00',
        dndEnd: '06:30',
        guidePush: false,
      },
    });
    expect(update.statusCode).toBe(200);
    expect(data<{ channelPriority: string[]; dndEnabled: boolean }>(update)).toMatchObject({
      channelPriority: ['wecom', 'wechat_clawbot'],
      dndEnabled: false,
    });

    const reloaded = await inject('GET', '/api/v1/notifications/preferences', {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(data<{ guidePush: boolean; dndStart: string }>(reloaded)).toMatchObject({
      guidePush: false,
      dndStart: '23:00',
    });

    const invalid = await inject('PUT', '/api/v1/notifications/preferences', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { dndStart: '25:99' },
    });
    expect(invalid.statusCode).toBe(400);

    const emptyChannels = await inject('PUT', '/api/v1/notifications/preferences', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { channelPriority: [] },
    });
    expect(emptyChannels.statusCode).toBe(400);
  });

  it('NOT-T03 主通道失败自动降级到次通道并记录投递状态', async () => {
    await bindChannel('wechat_clawbot', 'openid-wp12-fallback');
    await bindChannel('wecom', 'wecom-wp12-fallback');
    wechatShouldFail = true;

    const result = await notificationService.publish({
      tenantId,
      userIds: [adminId],
      category: 'todo',
      title: 'FAIL_WECHAT 回退通知',
      body: '主通道不可用',
    });
    expect(result.notificationIds).toHaveLength(1);

    const deliveries = await database
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.notificationId, result.notificationIds[0]!));
    expect(deliveries.map((item) => `${item.channelType}:${item.status}`).sort()).toEqual([
      'wechat_clawbot:failed',
      'wecom:sent',
    ]);
    expect(adapterCalls).toEqual(['wechat:FAIL_WECHAT 回退通知', 'wecom:FAIL_WECHAT 回退通知']);
  });

  it('NOT-T04 免打扰时段延迟到次日 08:30，urgent 可穿透', async () => {
    await bindChannel('wechat_clawbot', 'openid-wp12-dnd');
    const night = new Date('2026-12-08T14:30:00.000Z');
    const delayed = await notificationService.publish({
      tenantId,
      userIds: [adminId],
      category: 'record',
      title: '免打扰记录',
      now: night,
    });
    expect(delayed.notificationIds).toHaveLength(1);

    const pending = await database
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.notificationId, delayed.notificationIds[0]!));
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      channelType: 'wechat_clawbot',
      status: 'pending',
      attemptCount: 0,
    });
    expect(pending[0]!.nextAttemptAt?.toISOString()).toBe('2026-12-09T00:30:00.000Z');
    expect(adapterCalls).toEqual([]);

    await database
      .update(notificationDeliveries)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(notificationDeliveries.id, pending[0]!.id));
    const delivered = await notificationService.deliverDue(new Date());
    expect(delivered).toBe(1);
    expect(adapterCalls).toEqual(['wechat:免打扰记录']);
    const sent = await database
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.id, pending[0]!.id));
    expect(sent[0]).toMatchObject({ status: 'sent', attemptCount: 1 });

    adapterCalls.length = 0;
    const urgent = await notificationService.publish({
      tenantId,
      userIds: [adminId],
      category: 'record',
      title: '紧急记录',
      urgent: true,
      now: night,
    });
    expect(urgent.notificationIds).toHaveLength(1);
    const urgentDeliveries = await database
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.notificationId, urgent.notificationIds[0]!));
    expect(urgentDeliveries[0]).toMatchObject({ channelType: 'wechat_clawbot', status: 'sent' });
    expect(adapterCalls).toEqual(['wechat:紧急记录']);
  });

  it('NOT-T05 guide 每日最多一次且仅配置管理员可接收 system', async () => {
    const first = await notificationService.publish({
      tenantId,
      userIds: [adminId],
      category: 'guide',
      title: '引导任务',
      now: new Date('2026-12-08T04:00:00.000Z'),
    });
    expect(first.notificationIds).toHaveLength(1);
    const second = await notificationService.publish({
      tenantId,
      userIds: [adminId],
      category: 'guide',
      title: '引导任务重复',
      now: new Date('2026-12-08T05:00:00.000Z'),
    });
    expect(second.notificationIds).toHaveLength(0);
    expect(second.skippedByDailyGuideLimit).toBe(1);

    const system = await notificationService.publish({
      tenantId,
      userIds: [adminId, plainUserId],
      category: 'system',
      title: '系统告警',
    });
    expect(system.notificationIds).toHaveLength(1);
    expect(system.recipients).toBe(1);
    const guideRows = await database
      .select()
      .from(notifications)
      .where(eq(notifications.tenantId, tenantId));
    expect(guideRows.filter((row) => row.category === 'guide')).toHaveLength(1);
    expect(guideRows.filter((row) => row.category === 'system')).toHaveLength(1);
    expect(guideRows.find((row) => row.category === 'system')?.userId).toBe(adminId);
    expect(guideRows.filter((row) => row.userId === plainUserId)).toHaveLength(0);
  });
});
