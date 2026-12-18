import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { dirname, join } from 'node:path';
import type { AddressInfo } from 'node:net';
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
import { domainEvents } from '../src/common/db/schema/automation';
import { notifyRobotDeliveries } from '../src/common/db/schema/notify-robot';
import { AutomationService } from '../src/modules/automation/automation.service';
import { NotificationService } from '../src/modules/notify/notification.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const PASSWORD = 'Atlas-WP33-strong!';

interface InjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json: <T = unknown>() => T;
}

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

interface CapturedWebhook {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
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

describeWithDatabase('WP-33 实时 SSE、configVersion 广播与群机器人通道', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let pool: { end: () => Promise<void> };
  let baseUrl = '';
  let cookie = '';
  let csrf = '';
  let tenantId = '';
  let adminId = '';
  let mockServer: http.Server;
  let mockPort = 0;
  let webhookMode: 'ok' | 'fail' = 'ok';
  const captured: CapturedWebhook[] = [];

  async function inject(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ): Promise<InjectResponse> {
    return (await app.inject({
      method,
      url,
      headers: {
        cookie,
        ...(method === 'GET' ? {} : { 'x-csrf-token': csrf }),
      },
      ...(payload === undefined ? {} : { payload: payload as object }),
    })) as unknown as InjectResponse;
  }

  function data<T>(response: InjectResponse): T {
    return response.json<{ data: T }>().data;
  }

  async function createChangeset(title: string, ops: unknown[]) {
    const response = await inject('POST', '/api/v1/config/changesets', {
      title,
      ops,
      autoApply: false,
    });
    expect(response.statusCode, response.body).toBe(201);
    return data<{
      changeset: { id: string; opsJson: Array<Record<string, unknown>> };
      autoApplied: boolean;
    }>(response);
  }

  async function applyChangeset(id: string): Promise<void> {
    const response = await inject('POST', `/api/v1/config/changesets/${id}/apply`, {
      confirmHighRisk: true,
    });
    expect(response.statusCode, response.body).toBe(200);
  }

  async function triggerLowStockEvent(tag: string) {
    const [event] = await database
      .insert(domainEvents)
      .values({
        tenantId,
        eventType: 'inventory.stock_low',
        aggregateType: 'inventory_balance',
        aggregateId: randomUUID(),
        payload: { tag, currentQty: '40.0000', minQty: '50.0000' },
      })
      .returning();
    if (!event) throw new Error('写入库存告警事件失败');
    return app.get(AutomationService).handleEvent(event);
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    const created = createDatabase(databaseUrl);
    database = created.db;
    pool = created.pool;
    await database.execute(sql`truncate table tenants cascade`);

    mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        } catch {
          parsed = {};
        }
        captured.push({ path: req.url ?? '', headers: req.headers, body: parsed });
        if (webhookMode === 'fail') {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ errcode: 500, errmsg: 'mock failure' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }));
      });
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    mockPort = (mockServer.address() as AddressInfo).port;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AesGcmService)
      .useValue(new AesGcmService('wp33-test-master-key-0123456789'))
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

    const boot = await app.inject({
      method: 'POST',
      url: '/api/v1/system/bootstrap',
      payload: {
        companyName: 'WP33 实时通知测试企业',
        adminUsername: 'wp33admin',
        adminName: 'WP33 管理员',
        adminPassword: PASSWORD,
      },
    });
    expect(boot.statusCode, boot.body).toBe(200);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp33admin', password: PASSWORD },
    });
    expect(login.statusCode, login.body).toBe(200);
    cookie = cookieHeader(login as unknown as InjectResponse);
    csrf = cookieValue(login as unknown as InjectResponse, 'atlas_csrf') ?? '';
    const userRows = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'wp33admin'))
      .limit(1);
    adminId = userRows[0]?.id ?? '';
    tenantId = userRows[0]?.tenantId ?? '';
    expect(adminId).toBeTruthy();
    expect(tenantId).toBeTruthy();
  });

  afterAll(async () => {
    delete process.env.ATLAS_MCP_ALLOW_HOSTS;
    if (app) await app.close();
    if (mockServer) await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    if (pool) await pool.end();
  });

  it('NOT-ENH-T01 登录态 SSE 实时连接：1 秒内收到待办未读数与 configVersion 失效信号', async () => {
    const abort = new AbortController();
    const response = await fetch(`${baseUrl}/notifications/stream`, {
      headers: { cookie },
      signal: abort.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const events: SseEvent[] = [];
    let buffer = '';
    const readLoop = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf('\n\n');
          while (boundary >= 0) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            let eventName = 'message';
            let dataLine = '';
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
            }
            if (dataLine) {
              try {
                events.push({ event: eventName, data: JSON.parse(dataLine) as Record<string, unknown> });
              } catch {
                // 忽略无法解析的内容
              }
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // abort 关闭连接
      }
    })();
    const waitForEvent = async (
      predicate: (item: SseEvent) => boolean,
      timeoutMs = 1000,
    ): Promise<SseEvent> => {
      const started = Date.now();
      while (Date.now() - started <= timeoutMs) {
        const hit = events.find(predicate);
        if (hit) return hit;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`等待 SSE 事件超时，已收到：${JSON.stringify(events)}`);
    };

    try {
      const connected = await waitForEvent((item) => item.event === 'connected');
      expect(connected.data).toMatchObject({ unread: 0, todo: 0, configVersion: 1 });

      const todoStart = Date.now();
      const publishResult = await app.get(NotificationService).publish({
        tenantId,
        userIds: [adminId],
        category: 'todo',
        title: '审批待办：采购申请',
        body: '另一用户提交了采购申请，等待你审批',
        target: { targetType: 'record', id: randomUUID() },
      });
      expect(publishResult.notificationIds).toHaveLength(1);
      const unreadEvent = await waitForEvent(
        (item) =>
          item.event === 'unread.updated' && item.data.unread === 1 && item.data.todo === 1,
      );
      expect(Date.now() - todoStart).toBeLessThan(1000);
      expect(unreadEvent.data).toEqual({ unread: 1, todo: 1 });
      const created = await waitForEvent(
        (item) =>
          item.event === 'notification.created' &&
          (item.data.notification as { title?: string })?.title === '审批待办：采购申请',
      );
      expect(created.data).toMatchObject({ unread: 1, todo: 1 });

      const configStart = Date.now();
      const createdChangeset = await createChangeset('WP33 T01 配置信号', [
        {
          op: 'automation.upsert',
          code: 'wp33_t01_automation',
          name: 'WP33 T01 自动化',
          triggerType: 'manual.test',
          triggerConfig: {},
          actions: [
            {
              type: 'notify.send',
              category: 'todo',
              title: 'T01',
              body: '',
              recipients: [{ type: 'user', userId: adminId }],
            },
          ],
          enabled: false,
        },
      ]);
      await applyChangeset(createdChangeset.changeset.id);
      const versionEvent = await waitForEvent(
        (item) => item.event === 'config.version' && item.data.version === 2,
      );
      expect(Date.now() - configStart).toBeLessThan(1000);
      expect(versionEvent.data).toMatchObject({ version: 2, changesetId: createdChangeset.changeset.id });

      const markRead = await inject(
        'POST',
        `/api/v1/notifications/${publishResult.notificationIds[0]}/read`,
      );
      expect(markRead.statusCode, markRead.body).toBe(200);
      const cleared = await waitForEvent(
        (item) => item.event === 'unread.updated' && item.data.unread === 0 && item.data.todo === 0,
      );
      expect(cleared.data).toEqual({ unread: 0, todo: 0 });
    } finally {
      abort.abort();
      await readLoop;
    }
  });

  it('NOT-ENH-T02 群机器人配置走变更集、SSRF 校验、平台卡片渲染与失败退避重试', async () => {
    delete process.env.ATLAS_MCP_ALLOW_HOSTS;
    const blocked = await inject('POST', '/api/v1/config/changesets', {
      title: 'SSRF 拦截测试',
      ops: [
        {
          op: 'notify.robot.upsert',
          code: 'wp33_blocked',
          name: '内网机器人',
          channelType: 'webhook',
          webhookUrl: `http://127.0.0.1:${mockPort}/blocked`,
        },
      ],
    });
    expect(blocked.statusCode, blocked.body).toBe(400);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe('MCP_OUTBOUND_BLOCKED');

    process.env.ATLAS_MCP_ALLOW_HOSTS = '127.0.0.1';
    const baseHook = `http://127.0.0.1:${mockPort}`;
    const robotChangeset = await createChangeset('注册 WP33 群机器人', [
      {
        op: 'notify.robot.upsert',
        code: 'wp33_wecom',
        name: '企微告警群机器人',
        channelType: 'wecom',
        webhookUrl: `${baseHook}/wecom?key=wecom-key`,
        categories: ['todo', 'system'],
        enabled: true,
        description: '企业微信群机器人',
      },
      {
        op: 'notify.robot.upsert',
        code: 'wp33_dingtalk',
        name: '钉钉告警群机器人',
        channelType: 'dingtalk',
        webhookUrl: `${baseHook}/dingtalk?access_token=ding-key`,
        secret: 'SECwp33dingtalk',
        categories: ['todo', 'system'],
        enabled: true,
      },
      {
        op: 'notify.robot.upsert',
        code: 'wp33_webhook',
        name: '自定义 Webhook',
        channelType: 'webhook',
        webhookUrl: `${baseHook}/custom`,
        secret: 'custom-sign-secret',
        categories: ['system'],
        enabled: true,
      },
    ]);
    expect(robotChangeset.autoApplied).toBe(false);
    const scrubbedOps = robotChangeset.changeset.opsJson;
    for (const op of scrubbedOps) {
      expect(op.webhookUrl).toBeUndefined();
      expect(op.webhookUrlEnc).toBeUndefined();
      expect(op.secret).toBeUndefined();
      expect(op.secretEnc).toBeUndefined();
      expect(op.hasWebhookUrl).toBe(true);
    }
    await applyChangeset(robotChangeset.changeset.id);

    const robotsResponse = await inject('GET', '/api/v1/notifications/robots');
    expect(robotsResponse.statusCode, robotsResponse.body).toBe(200);
    const robots = data<Array<Record<string, unknown>>>(robotsResponse);
    expect(robots).toHaveLength(3);
    expect(robots.find((item) => item.code === 'wp33_dingtalk')).toMatchObject({
      channelType: 'dingtalk',
      hasWebhookUrl: true,
      hasSecret: true,
      enabled: true,
    });
    expect(JSON.stringify(robots)).not.toContain('SECwp33dingtalk');
    expect(JSON.stringify(robots)).not.toContain('127.0.0.1');

    const automationChangeset = await createChangeset('WP33 库存告警自动化', [
      {
        op: 'automation.upsert',
        code: 'wp33_stock_low_alert',
        name: '低库存自动告警通知',
        triggerType: 'inventory.stock_low',
        triggerConfig: {},
        actions: [
          {
            type: 'notify.send',
            category: 'system',
            title: '库存告警：物料余额低于安全库存',
            body: '当前余额 40，低于安全下限 50，请及时补货',
            urgent: true,
            recipients: [{ type: 'user', userId: adminId }],
          },
        ],
        enabled: true,
      },
    ]);
    await applyChangeset(automationChangeset.changeset.id);

    const outcome = await triggerLowStockEvent('low-stock-1');
    expect(outcome).toMatchObject({ matched: 1, succeeded: 1, failed: 0 });
    expect(captured).toHaveLength(3);

    const wecomReq = captured.find((item) => item.path.startsWith('/wecom'));
    expect(wecomReq?.body).toMatchObject({
      msgtype: 'template_card',
      template_card: {
        card_type: 'text_notice',
        main_title: { title: '库存告警：物料余额低于安全库存' },
      },
    });
    const dingReq = captured.find((item) => item.path.startsWith('/dingtalk'));
    expect(dingReq?.body).toMatchObject({
      msgtype: 'actionCard',
      actionCard: { title: '库存告警：物料余额低于安全库存' },
    });
    const dingUrl = new URL(`http://placeholder${dingReq?.path}`);
    expect(dingUrl.searchParams.get('timestamp')).toBeTruthy();
    expect(dingUrl.searchParams.get('sign')).toBeTruthy();
    const customReq = captured.find((item) => item.path === '/custom');
    expect(customReq?.body).toMatchObject({
      event: 'notification',
      card: { title: '库存告警：物料余额低于安全库存', type: 'notice' },
    });
    expect(String(customReq?.body.text)).toContain('库存告警：物料余额低于安全库存');
    expect(String(customReq?.headers['x-atlas-signature'])).toMatch(/^sha256=[0-9a-f]{64}$/);

    const deliveriesResponse = await inject('GET', '/api/v1/notifications/robots/deliveries?limit=20');
    expect(deliveriesResponse.statusCode, deliveriesResponse.body).toBe(200);
    const sentDeliveries = data<Array<Record<string, unknown>>>(deliveriesResponse);
    expect(sentDeliveries).toHaveLength(3);
    for (const delivery of sentDeliveries) {
      expect(delivery).toMatchObject({ status: 'sent', attemptCount: 1, errorMessage: null });
      expect((delivery.attempts as unknown[]).length).toBe(1);
      expect(delivery.sentAt).toBeTruthy();
    }

    // 失败退避：Webhook 返回 HTTP 500 时记录失败日志并延迟重试
    webhookMode = 'fail';
    const failedOutcome = await triggerLowStockEvent('low-stock-2');
    expect(failedOutcome).toMatchObject({ matched: 1, succeeded: 1, failed: 0 });
    const failedDeliveriesResponse = await inject(
      'GET',
      '/api/v1/notifications/robots/deliveries?limit=20',
    );
    const failedDeliveries = data<Array<Record<string, unknown>>>(failedDeliveriesResponse);
    const pending = failedDeliveries.filter((item) => item.status === 'pending');
    expect(pending).toHaveLength(3);
    for (const delivery of pending) {
      expect(delivery.attemptCount).toBe(1);
      expect(String(delivery.errorMessage)).toContain('HTTP 500');
      const attempts = delivery.attempts as Array<Record<string, unknown>>;
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({ attempt: 1, status: 'failed' });
      const delay =
        new Date(String(delivery.nextAttemptAt)).getTime() - new Date(String(delivery.createdAt)).getTime();
      expect(delay).toBeGreaterThan(50_000);
      expect(delay).toBeLessThan(75_000);
    }

    // 到期后由通知服务 deliverDue 重试并成功（投递日志保留两次尝试）
    webhookMode = 'ok';
    const beforeRetryRequests = captured.length;
    await database
      .update(notifyRobotDeliveries)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(
        and(
          eq(notifyRobotDeliveries.tenantId, tenantId),
          eq(notifyRobotDeliveries.status, 'pending'),
        ),
      );
    const processed = await app.get(NotificationService).deliverDue(new Date());
    expect(processed).toBeGreaterThanOrEqual(3);
    expect(captured.length).toBe(beforeRetryRequests + 3);
    const retriedDeliveries = data<Array<Record<string, unknown>>>(
      await inject('GET', '/api/v1/notifications/robots/deliveries?limit=20'),
    ).filter((item) => item.title === '库存告警：物料余额低于安全库存' && item.status === 'sent');
    const retried = retriedDeliveries.filter((item) => item.attemptCount === 2);
    expect(retried).toHaveLength(3);
    for (const delivery of retried) {
      expect((delivery.attempts as unknown[]).length).toBe(2);
      expect(delivery.sentAt).toBeTruthy();
    }

    // 发送阶段再次做 SSRF 校验：清除放行主机后不会发出网络请求
    delete process.env.ATLAS_MCP_ALLOW_HOSTS;
    const requestsBeforeBlockedSend = captured.length;
    const blockedPublish = await app.get(NotificationService).publish({
      tenantId,
      userIds: [adminId],
      category: 'system',
      title: 'SSRF 发送时校验',
      body: '不允许访问回环地址',
    });
    expect(blockedPublish.recipients).toBe(1);
    const blockedDeliveries = await database
      .select()
      .from(notifyRobotDeliveries)
      .where(
        and(
          eq(notifyRobotDeliveries.tenantId, tenantId),
          eq(notifyRobotDeliveries.title, 'SSRF 发送时校验'),
        ),
      );
    expect(blockedDeliveries.length).toBe(3);
    for (const delivery of blockedDeliveries) {
      expect(delivery.errorMessage).toContain('出站安全策略拦截');
      expect(delivery.status).toBe('pending');
    }
    expect(captured.length).toBe(requestsBeforeBlockedSend);
  });
});