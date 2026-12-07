import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { PasswordService } from '../src/common/security/password.service';
import { userSessions, users } from '../src/common/db/schema/auth';
import { tenantWhere } from '../src/common/db/repository';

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

describeWithDatabase('WP-05 初始化、认证、会话与审计', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let adminId: string;
  let tenantId: string;
  const password = 'Atlas12345';

  async function inject(
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    options: { payload?: unknown; cookie?: string; csrf?: string } = {},
  ): Promise<InjectResponse> {
    const headers: Record<string, string> = {};
    if (options.cookie) headers.cookie = options.cookie;
    if (options.csrf) headers['x-csrf-token'] = options.csrf;
    return (await app.inject({
      method,
      url,
      headers,
      payload: options.payload as object | undefined,
    })) as unknown as InjectResponse;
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
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('未初始化时公开状态可读，受保护接口返回 401', async () => {
    const health = await inject('GET', '/api/v1/healthz');
    expect(health.statusCode).toBe(200);

    const status = await inject('GET', '/api/v1/system/bootstrap-status');
    expect(status.statusCode).toBe(200);
    expect(status.json<{ data: { initialized: boolean } }>().data.initialized).toBe(false);

    const me = await inject('GET', '/api/v1/me');
    expect(me.statusCode).toBe(401);
    expect(me.json<{ error: { code: string } }>().error.code).toBe('AUTH_UNAUTHORIZED');
  });

  it('首次初始化拒绝弱密码，成功后永久关闭，且不预设默认密码', async () => {
    const weak = await inject('POST', '/api/v1/system/bootstrap', {
      payload: {
        companyName: 'Atlas 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: 'weak',
      },
    });
    expect(weak.statusCode).toBe(400);
    expect(weak.json<{ error: { code: string } }>().error.code).toBe('VALIDATION_FAILED');

    const created = await inject('POST', '/api/v1/system/bootstrap', {
      payload: {
        companyName: 'Atlas 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: password,
      },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json<{ data: { initialized: boolean } }>().data.initialized).toBe(true);

    const again = await inject('POST', '/api/v1/system/bootstrap', {
      payload: {
        companyName: '重复初始化',
        adminUsername: 'admin2',
        adminPassword: password,
      },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json<{ error: { code: string } }>().error.code).toBe('CONFLICT');

    const rows = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'admin'))
      .limit(1);
    expect(rows.length).toBeGreaterThan(0);
    adminId = rows[0]?.id ?? '';
    tenantId = rows[0]?.tenantId ?? '';
  });

  it('登录失败写入审计；正确登录下发 HttpOnly 会话与 CSRF Cookie', async () => {
    const failed = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'WrongPass123' },
    });
    expect(failed.statusCode).toBe(401);
    expect(failed.json<{ error: { code: string } }>().error.code).toBe('AUTH_INVALID_CREDENTIALS');

    const loggedIn = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password },
    });
    expect(loggedIn.statusCode).toBe(200);
    expect(cookieValue(loggedIn, 'atlas_sid')).toBeTruthy();
    expect(cookieValue(loggedIn, 'atlas_csrf')).toBeTruthy();
    const sessionCookie = setCookies(loggedIn).find((cookie) => cookie.startsWith('atlas_sid='));
    expect(sessionCookie).toContain('HttpOnly');

    const body = loggedIn.json<{
      data: { user: { username: string; isConfigAdmin: boolean; mustChangePassword: boolean } };
    }>();
    expect(body.data.user.username).toBe('admin');
    expect(body.data.user.isConfigAdmin).toBe(true);
    expect(body.data.user.mustChangePassword).toBe(false);

    const me = await inject('GET', '/api/v1/me', { cookie: cookieHeader(loggedIn) });
    expect(me.statusCode).toBe(200);
    expect(me.json<{ data: { username: string } }>().data.username).toBe('admin');

    const audit = await database.execute<{ count: number }>(sql`
      select count(*)::int as count from audit_logs
    `);
    expect(audit.rows[0]?.count ?? 0).toBeGreaterThanOrEqual(3);
  });

  it('写接口必须携带与 Cookie 匹配的 CSRF 头', async () => {
    const loggedIn = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password },
    });
    const cookie = cookieHeader(loggedIn);
    const csrf = cookieValue(loggedIn, 'atlas_csrf');

    const blocked = await inject('POST', '/api/v1/auth/change-password', {
      cookie,
      payload: { currentPassword: password, newPassword: 'Atlas67890' },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe('AUTH_FORBIDDEN');

    const changed = await inject('POST', '/api/v1/auth/change-password', {
      cookie,
      csrf,
      payload: { currentPassword: password, newPassword: 'Atlas67890' },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json<{ data: { mustChangePassword: boolean } }>().data.mustChangePassword).toBe(
      false,
    );
  });

  it('改密后旧密码失效、新密码可登录，登出后会话失效', async () => {
    const oldLogin = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password },
    });
    expect(oldLogin.statusCode).toBe(401);

    const loggedIn = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas67890' },
    });
    expect(loggedIn.statusCode).toBe(200);
    const cookie = cookieHeader(loggedIn);
    const csrf = cookieValue(loggedIn, 'atlas_csrf');

    const logout = await inject('POST', '/api/v1/auth/logout', { cookie, csrf });
    expect(logout.statusCode).toBe(200);
    const me = await inject('GET', '/api/v1/me', { cookie });
    expect(me.statusCode).toBe(401);
  });

  it('服务账号禁止人工登录并返回 403 AUTH_FORBIDDEN', async () => {
    const passwordService = new PasswordService();
    await database.insert(users).values({
      tenantId,
      username: 'open-api-bot',
      name: '开放接口服务账号',
      passwordHash: await passwordService.hash('BotPassword123'),
      isServiceAccount: true,
      mustChangePassword: false,
    });

    const result = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'open-api-bot', password: 'BotPassword123' },
    });
    expect(result.statusCode).toBe(403);
    expect(result.json<{ error: { code: string } }>().error.code).toBe('AUTH_FORBIDDEN');

    const serviceRows = await database
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, 'open-api-bot'))
      .limit(1);
    const serviceUserId = serviceRows[0]?.id ?? '';
    const rawToken = 'service-account-session-token';
    await database.insert(userSessions).values({
      tenantId,
      userId: serviceUserId,
      tokenHash: createHash('sha256').update(rawToken).digest('hex'),
      clientType: 'web',
      expiresAt: new Date(Date.now() + 60_000),
    });
    const guarded = await inject('GET', '/api/v1/me', {
      cookie: `atlas_sid=${rawToken}`,
    });
    expect(guarded.statusCode).toBe(403);
    expect(guarded.json<{ error: { code: string } }>().error.code).toBe('AUTH_FORBIDDEN');
  });

  it('首登强制改密：未改密前仅允许查看本人、改密和登出', async () => {
    const passwordService = new PasswordService();
    await database.insert(users).values({
      tenantId,
      username: 'first-login-user',
      name: '首登用户',
      passwordHash: await passwordService.hash('FirstLogin123'),
      mustChangePassword: true,
    });

    const loggedIn = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'first-login-user', password: 'FirstLogin123' },
    });
    expect(loggedIn.statusCode).toBe(200);
    const cookie = cookieHeader(loggedIn);
    const csrf = cookieValue(loggedIn, 'atlas_csrf');

    const me = await inject('GET', '/api/v1/me', { cookie });
    expect(me.statusCode).toBe(200);
    expect(me.json<{ data: { mustChangePassword: boolean } }>().data.mustChangePassword).toBe(true);

    const blocked = await inject('GET', '/api/v1/me/sessions', { cookie });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe(
      'AUTH_PASSWORD_MUST_CHANGE',
    );

    const changed = await inject('POST', '/api/v1/auth/change-password', {
      cookie,
      csrf,
      payload: { currentPassword: 'FirstLogin123', newPassword: 'FirstLogin456' },
    });
    expect(changed.statusCode).toBe(200);

    const sessions = await inject('GET', '/api/v1/me/sessions', { cookie });
    expect(sessions.statusCode).toBe(200);
  });

  it('邀请注册可创建账号并自动登录，重复使用被拒绝', async () => {
    const token = `invite-${randomBytes(8).toString('hex')}`;
    await database.execute(sql`
      insert into invite_tokens (tenant_id, token, max_uses, expires_at, created_by)
      values (${tenantId}, ${token}, 1, now() + interval '1 day', ${adminId})
    `);

    const info = await inject('GET', `/api/v1/auth/invite/${token}`);
    expect(info.statusCode).toBe(200);
    expect(info.json<{ data: { tenantName: string } }>().data.tenantName).toBe('Atlas 测试企业');

    const accepted = await inject('POST', `/api/v1/auth/invite/${token}/accept`, {
      payload: {
        username: 'invited-user',
        name: '受邀用户',
        password: 'Invited12345',
      },
    });
    expect(accepted.statusCode).toBe(200);
    expect(cookieValue(accepted, 'atlas_sid')).toBeTruthy();

    const profile = await inject('GET', '/api/v1/me', { cookie: cookieHeader(accepted) });
    expect(profile.statusCode).toBe(200);
    expect(profile.json<{ data: { username: string } }>().data.username).toBe('invited-user');

    const duplicated = await inject('POST', `/api/v1/auth/invite/${token}/accept`, {
      payload: {
        username: 'invited-user-2',
        name: '重复受邀',
        password: 'Invited12345',
      },
    });
    expect(duplicated.statusCode).toBe(404);
  });

  it('小程序 Bearer Token 可独立认证，不依赖 Cookie', async () => {
    const loggedIn = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas67890', clientType: 'mp_weixin' },
    });
    expect(loggedIn.statusCode).toBe(200);
    const token = loggedIn.json<{ data: { token?: string } }>().data.token;
    expect(token).toBeTruthy();
    expect(setCookies(loggedIn)).toHaveLength(0);

    const me = await inject('GET', '/api/v1/me', {
      cookie: '',
      payload: undefined,
    });
    expect(me.statusCode).toBe(401);

    const bearerMe = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(bearerMe.statusCode).toBe(200);
    expect((bearerMe.json() as { data: { username: string } }).data.username).toBe('admin');
  });

  it('会话列表不泄露令牌，且可踢下线其他设备', async () => {
    const first = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas67890', clientType: 'web' },
    });
    const second = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas67890', clientType: 'h5' },
    });
    const firstCookie = cookieHeader(first);
    const firstCsrf = cookieValue(first, 'atlas_csrf');
    const secondCookie = cookieHeader(second);

    const sessions = await inject('GET', '/api/v1/me/sessions', { cookie: firstCookie });
    expect(sessions.statusCode).toBe(200);
    const items = sessions.json<{
      data: Array<{ id: string; token?: string; current: boolean }>;
    }>().data;
    expect(items.some((session) => session.current)).toBe(true);
    expect(items.every((session) => session.token === undefined)).toBe(true);
    const other = items.find((session) => !session.current);
    expect(other).toBeTruthy();

    const revoked = await inject('DELETE', `/api/v1/me/sessions/${other?.id}`, {
      cookie: firstCookie,
      csrf: firstCsrf,
    });
    expect(revoked.statusCode).toBe(200);
    const secondMe = await inject('GET', '/api/v1/me', { cookie: secondCookie });
    expect(secondMe.statusCode).toBe(401);
  });

  it('综合审计查询只允许管理员并返回分页结果', async () => {
    const loggedIn = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas67890' },
    });
    const result = await inject('GET', '/api/v1/system/audit?page=1&pageSize=20', {
      cookie: cookieHeader(loggedIn),
    });
    expect(result.statusCode).toBe(200);
    const body = result.json<{
      data: { items: Array<{ action: string; traceId?: string }>; total: number };
    }>();
    expect(body.data.total).toBeGreaterThan(0);
    expect(body.data.items.some((item) => item.action === 'auth.login')).toBe(true);
  });
});
