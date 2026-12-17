import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, count, eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { AesGcmService } from '../src/common/security/aes-gcm.service';
import { auditLogs } from '../src/common/db/schema/report';
import { users } from '../src/common/db/schema/auth';
import { records } from '../src/common/db/schema/meta';
import { mcpApiKeys, mcpCallLogs } from '../src/common/db/schema/mcp';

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

describeWithDatabase('WP-28 双向 MCP 协议网关', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let adminCookie = '';
  let adminCsrf = '';
  let staffCookie = '';
  let staffCsrf = '';
  let tenantId = '';
  let staffId = '';
  let adminId = '';
  let mcpToken = '';
  let adminMcpToken = '';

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

  async function mcpRpc(
    token: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<InjectResponse> {
    return inject('POST', '/api/v1/mcp/stream', {
      payload: body,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json, text/event-stream',
        ...headers,
      },
    });
  }

  async function callTool(
    token: string,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<{
    jsonrpc: string;
    id: number;
    result?: {
      content: Array<{ type: string; text: string }>;
      structuredContent?: unknown;
      isError: boolean;
    };
    error?: { code: number; message: string; data?: unknown };
  }> {
    const response = await mcpRpc(token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    expect(response.statusCode).toBe(200);
    return response.json();
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    database = createDatabase(databaseUrl as string).db;
    await database.execute(sql`truncate table tenants cascade`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AesGcmService)
      .useValue(new AesGcmService('wp28-test-master-key-0123456789'))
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
        companyName: 'WP-28 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: 'Atlas12345',
      },
    });
    expect(bootstrap.statusCode).toBe(200);
    const login = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas12345' },
    });
    expect(login.statusCode).toBe(200);
    adminCookie = cookieHeader(login);
    adminCsrf = cookieValue(login, 'atlas_csrf') ?? '';

    const userRows = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'admin'))
      .limit(1);
    adminId = userRows[0]?.id ?? '';
    tenantId = userRows[0]?.tenantId ?? '';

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
    const tree = await inject('GET', '/api/v1/org/tree', { cookie: adminCookie });
    const hqId = data<{ items: Array<{ id: string }> }>(tree).items[0]?.id ?? '';

    const rolesResponse = await inject('GET', '/api/v1/iam/roles', { cookie: adminCookie });
    const roles = data<{ items: Array<{ id: string; code: string }> }>(rolesResponse).items;
    const staffRoleId = roles.find((role) => role.code === 'staff')?.id ?? '';

    const createStaff = await inject('POST', '/api/v1/org/users', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        username: 'staff1',
        name: '员工一',
        password: 'Staff12345',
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
      payload: { username: 'staff1', password: 'Staff12345' },
    });
    expect(staffLogin.statusCode).toBe(200);
    staffCookie = cookieHeader(staffLogin);
    staffCsrf = cookieValue(staffLogin, 'atlas_csrf') ?? '';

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
            schema: { fields: [{ code: 'title', name: '标题', type: 'text' }] },
          },
        ],
      },
    });
    expect(createObject.statusCode).toBe(201);
    const grant = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '授予员工采购申请读写',
        autoApply: true,
        ops: [{ op: 'role.perm.set', roleCode: 'staff', grant: ['obj:pr:read', 'obj:pr:create'] }],
      },
    });
    expect(grant.statusCode).toBe(201);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('MCP-T01：API Key 绑定真实用户，协议版本、参数校验与数据范围约束', async () => {
    const createKey = await inject('POST', '/api/v1/mcp/keys', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { name: '员工测试密钥', userId: staffId, rateLimitRpm: 60 },
    });
    expect(createKey.statusCode).toBe(201);
    const keyData = data<{ token: string; key: { id: string; keyId: string; userId: string } }>(
      createKey,
    );
    expect(keyData.token).toMatch(/^mk_live_[0-9a-f]+\.[A-Za-z0-9_-]{20,}$/);
    expect(keyData.key.userId).toBe(staffId);
    mcpToken = keyData.token;
    const stored = await database
      .select()
      .from(mcpApiKeys)
      .where(eq(mcpApiKeys.id, keyData.key.id))
      .limit(1);
    expect(stored[0]?.secretHash).not.toContain(keyData.token.split('.')[1] ?? '');

    // 初始化：支持 2025-03-26 与 2024-11-05，非法协议版本明确拒绝
    const init = await mcpRpc(mcpToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'wp28', version: '1.0.0' } },
    });
    expect(init.statusCode).toBe(200);
    expect(init.json<{ result: { protocolVersion: string } }>().result.protocolVersion).toBe(
      '2025-03-26',
    );
    const legacy = await mcpRpc(mcpToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    expect(legacy.json<{ result: { protocolVersion: string } }>().result.protocolVersion).toBe(
      '2024-11-05',
    );
    const badVersion = await mcpRpc(mcpToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'initialize',
      params: { protocolVersion: '1999-01-01' },
    });
    expect(badVersion.json<{ error: { code: number } }>().error.code).toBe(-32602);

    // 无令牌被拒绝
    const unauth = await inject('POST', '/api/v1/mcp/stream', {
      payload: { jsonrpc: '2.0', id: 1, method: 'ping' },
    });
    expect(unauth.statusCode).toBe(401);

    // 身份与数据范围工具
    const who = await callTool(mcpToken, 'who_am_i');
    const whoData = who.result?.structuredContent as {
      user: { username: string; isConfigAdmin: boolean };
      tenant: { id: string };
    };
    expect(whoData.user.username).toBe('staff1');
    expect(whoData.user.isConfigAdmin).toBe(false);
    expect(whoData.tenant.id).toBe(tenantId);

    const scope = await callTool(mcpToken, 'my_data_scope', { objectCode: 'pr' });
    const scopeData = scope.result?.structuredContent as {
      objectCode: string;
      unrestricted: boolean;
    };
    expect(scopeData.objectCode).toBe('pr');
    expect(scopeData.unrestricted).toBe(false);

    // 记录数据范围：管理员与员工各创建一条记录，员工 MCP 仅能看到自己的一条
    const adminRecord = await inject('POST', '/api/v1/records/pr', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { data: { title: '管理员的申请' } },
    });
    expect(adminRecord.statusCode).toBe(201);
    const staffRecord = await inject('POST', '/api/v1/records/pr', {
      cookie: staffCookie,
      csrf: staffCsrf,
      payload: { data: { title: '员工自己的申请' } },
    });
    expect(staffRecord.statusCode).toBe(201);

    const list = await callTool(mcpToken, 'record_list', { objectCode: 'pr', pageSize: 50 });
    const listData = list.result?.structuredContent as { total: number; items: unknown[] };
    expect(listData.total).toBe(1);
    expect(listData.items).toHaveLength(1);

    // enforce 模式：非法参数被 -32602 拦截
    const invalidArgs = await mcpRpc(mcpToken, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'record_list', arguments: { objectCode: 'pr', unknownField: true } },
    });
    expect(invalidArgs.json<{ error: { code: number } }>().error.code).toBe(-32602);
  });

  it('MCP-T02：写操作遵循草稿确认与幂等审批边界，不暴露配置发布工具并写审计', async () => {
    const listed = await mcpRpc(mcpToken, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const tools = listed.json<{
      result: { tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }> };
    }>().result.tools;
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining(['record_create_draft', 'record_confirm_draft', 'task_approve']),
    );
    for (const name of names) {
      expect(name).not.toMatch(/(config|changeset|publish|rollback|plugin|system)/i);
    }
    const publishAttempt = await mcpRpc(mcpToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'config_publish', arguments: {} },
    });
    const publishBody = publishAttempt.json<{ error: { code: number; data: { code: string } } }>();
    expect(publishBody.error.code).toBe(-32602);
    expect(publishBody.error.data.code).toBe('MCP_TOOL_NOT_FOUND');

    // 缺少幂等键的审批写入被参数校验拦截
    const missingIdem = await mcpRpc(mcpToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'task_approve',
        arguments: { taskId: '00000000-0000-4000-8000-000000000001' },
      },
    });
    expect(missingIdem.json<{ error: { code: number } }>().error.code).toBe(-32602);

    // 写操作先生成草稿，不直接落库
    const draft = await callTool(mcpToken, 'record_create_draft', {
      objectCode: 'pr',
      data: { title: '外部 AI 草稿' },
    });
    const draftData = draft.result?.structuredContent as {
      draftId: string;
      status: string;
      confirmTool: string;
    };
    expect(draftData.status).toBe('pending');
    expect(draftData.confirmTool).toBe('record_confirm_draft');
    const beforeConfirm = await database
      .select({ value: count() })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, 'pr'),
          sql`${records.data}->>'title' = '外部 AI 草稿'`,
        ),
      );
    expect(Number(beforeConfirm[0]?.value ?? 0)).toBe(0);

    const confirmed = await callTool(mcpToken, 'record_confirm_draft', {
      draftId: draftData.draftId,
    });
    expect(confirmed.result?.isError).toBe(false);
    const afterConfirm = await database
      .select({ value: count() })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, 'pr'),
          sql`${records.data}->>'title' = '外部 AI 草稿'`,
        ),
      );
    expect(Number(afterConfirm[0]?.value ?? 0)).toBe(1);

    // 重复确认被拒绝，保证一次性边界
    const repeat = await callTool(mcpToken, 'record_confirm_draft', {
      draftId: draftData.draftId,
    });
    expect(repeat.result?.isError).toBe(true);
    expect(JSON.parse(repeat.result?.content[0]?.text ?? '{}')).toMatchObject({ code: 'CONFLICT' });

    // 写工具调用写入业务审计与 MCP 调用追踪
    const audits = await database
      .select({ value: count() })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.action, 'mcp.tool.record_create_draft')),
      );
    expect(Number(audits[0]?.value ?? 0)).toBeGreaterThanOrEqual(1);
    const logs = await database
      .select({ value: count() })
      .from(mcpCallLogs)
      .where(and(eq(mcpCallLogs.tenantId, tenantId), eq(mcpCallLogs.direction, 'inbound')));
    expect(Number(logs[0]?.value ?? 0)).toBeGreaterThanOrEqual(3);
  });

  it('MCP-T03：外部 MCP 地址 SSRF 拦截 400 MCP_OUTBOUND_BLOCKED，合法注册必须走变更集并显式确认高风险', async () => {
    for (const url of ['http://127.0.0.1:3000/mcp', 'http://169.254.169.254/latest/meta-data']) {
      const blocked = await inject('POST', '/api/v1/config/changesets', {
        cookie: adminCookie,
        csrf: adminCsrf,
        payload: {
          title: '注册非法外部 MCP 服务',
          autoApply: true,
          ops: [{ op: 'mcp.server.upsert', code: 'evil_mcp', name: '非法服务', url }],
        },
      });
      expect(blocked.statusCode).toBe(400);
      expect(blocked.json<{ error: { code: string } }>().error.code).toBe('MCP_OUTBOUND_BLOCKED');
    }

    const valid = await inject('POST', '/api/v1/config/changesets', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: {
        title: '注册外部 MCP 服务',
        autoApply: true,
        ops: [
          {
            op: 'mcp.server.upsert',
            code: 'partner_crm',
            name: '伙伴 CRM',
            url: 'https://93.184.216.34/mcp',
            authType: 'bearer',
            authToken: 'partner-token',
            timeoutMs: 8000,
          },
        ],
      },
    });
    expect(valid.statusCode).toBe(201);
    const validData = data<{
      autoApplied: boolean;
      changeset: { id: string; isHighRisk: boolean };
      validation: { highRiskReasons: string[] };
    }>(valid);
    expect(validData.autoApplied).toBe(false);
    expect(validData.changeset.isHighRisk).toBe(true);
    expect(validData.validation.highRiskReasons.join('')).toContain('外部 MCP 服务');

    const applyWithoutConfirm = await inject(
      'POST',
      `/api/v1/config/changesets/${validData.changeset.id}/apply`,
      { cookie: adminCookie, csrf: adminCsrf, payload: { confirmHighRisk: false } },
    );
    expect(applyWithoutConfirm.statusCode).toBe(409);
    expect(applyWithoutConfirm.json<{ error: { code: string } }>().error.code).toBe(
      'CFG_HIGH_RISK_CONFIRM_REQUIRED',
    );
    const applyConfirmed = await inject(
      'POST',
      `/api/v1/config/changesets/${validData.changeset.id}/apply`,
      { cookie: adminCookie, csrf: adminCsrf, payload: { confirmHighRisk: true } },
    );
    expect([200, 201]).toContain(applyConfirmed.statusCode);

    const servers = await inject('GET', '/api/v1/mcp/servers', { cookie: adminCookie });
    expect(servers.statusCode).toBe(200);
    const serverItems = data<{
      items: Array<{ code: string; authType: string; hasAuthToken: boolean; enabled: boolean }>;
    }>(servers).items;
    const partner = serverItems.find((item) => item.code === 'partner_crm');
    expect(partner).toMatchObject({ authType: 'bearer', hasAuthToken: true, enabled: true });
    expect(JSON.stringify(servers.json())).not.toContain('partner-token');
  });

  it('API Key 管理与吊销：为新用户签发并吊销后立即失效', async () => {
    const create = await inject('POST', '/api/v1/mcp/keys', {
      cookie: adminCookie,
      csrf: adminCsrf,
      payload: { name: '管理员密钥', rateLimitRpm: 30 },
    });
    expect(create.statusCode).toBe(201);
    const created = data<{ token: string; key: { id: string; userId: string } }>(create);
    expect(created.key.userId).toBe(adminId);
    adminMcpToken = created.token;

    const beforeRevoke = await mcpRpc(adminMcpToken, { jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(beforeRevoke.statusCode).toBe(200);

    const revoke = await inject('POST', `/api/v1/mcp/keys/${created.key.id}/revoke`, {
      cookie: adminCookie,
      csrf: adminCsrf,
    });
    expect(revoke.statusCode).toBe(200);
    const afterRevoke = await mcpRpc(adminMcpToken, { jsonrpc: '2.0', id: 2, method: 'ping' });
    expect(afterRevoke.statusCode).toBe(401);
  });
});
