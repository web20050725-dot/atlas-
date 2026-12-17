import { describe, expect, it, vi } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import type { AtomicOp } from '@atlas/changeset';
import type { Database } from '../src/common/db/db';
import type { AesGcmService } from '../src/common/security/aes-gcm.service';
import type { PermissionCacheService } from '../src/common/security/permission-cache.service';
import type { AuditService } from '../src/modules/audit/audit.service';
import type { AuthRepository } from '../src/modules/auth/auth.repository';
import type { AuthContext } from '../src/modules/auth/auth.types';
import type { ConfigBroadcastService } from '../src/modules/config/config.broadcast';
import { ConfigExecutor, type ConfigTransaction } from '../src/modules/config/config.executor';
import type { ConfigRepository } from '../src/modules/config/config.repository';
import { ConfigService } from '../src/modules/config/config.service';
import { McpAuthGuard } from '../src/modules/mcp/mcp-auth.guard';
import { McpKeyService } from '../src/modules/mcp/mcp-key.service';
import { McpRateLimiterService } from '../src/modules/mcp/mcp-rate-limiter.service';
import { McpToolsService } from '../src/modules/mcp/mcp-tools.service';

const aesStub = {
  encrypt: vi.fn((plain: string) => `enc:${plain}`),
  decrypt: vi.fn((cipher: string) => cipher.replace(/^enc:/, '')),
} as unknown as AesGcmService;

function makeAuth(overrides: Partial<AuthContext['currentUser']> = {}): AuthContext {
  return {
    tenant: { id: 'tenant-1', name: '测试企业', configVersion: 1, status: 'active' },
    user: { id: 'user-1', status: 'active', isServiceAccount: false },
    session: { ip: '127.0.0.1' },
    via: 'cookie',
    currentUser: {
      id: 'user-1',
      username: 'staff1',
      name: '普通员工',
      isConfigAdmin: false,
      permissions: ['cfg:changeset:propose', 'cfg:changeset:read', 'mcp:key:read', 'mcp:key:write'],
      dataScope: 'self',
      configVersion: 1,
      mustChangePassword: false,
      ...overrides,
    },
  } as unknown as AuthContext;
}

describe('WP-28 安全审查回归测试', () => {
  it('ConfigService 落库前加密 mcp.server.upsert.authToken，对外响应脱敏且拒绝外部提交 authTokenEnc', async () => {
    let savedOps: unknown = null;
    const repo = {
      getTenant: vi.fn(async () => ({ id: 'tenant-1', configVersion: 1 })),
      getContext: vi.fn(async () => ({
        orgUnitTypes: [],
        orgUnits: [],
        roles: [],
        objects: [],
        flows: [],
        automations: [],
        dashboards: [],
      })),
      createChangeset: vi.fn(async (input: { opsJson: unknown }) => {
        savedOps = input.opsJson;
        return {
          id: 'cs-1',
          opsJson: input.opsJson,
          inverseOps: null,
          status: 'validated',
          isHighRisk: true,
        };
      }),
      getChangeset: vi.fn(async () => ({
        id: 'cs-1',
        opsJson: savedOps,
        inverseOps: [
          {
            op: 'mcp.server.upsert',
            code: 'erp',
            name: 'ERP',
            url: 'https://mcp.example.com',
            authType: 'bearer',
            authTokenEnc: 'enc:old-secret',
          },
        ],
      })),
    } as unknown as ConfigRepository;

    const service = new ConfigService(
      {} as Database,
      repo,
      {} as ConfigExecutor,
      { record: vi.fn(async () => undefined) } as unknown as AuditService,
      {} as PermissionCacheService,
      {} as ConfigBroadcastService,
      aesStub,
    );

    // 外部直接提交 authTokenEnc 必须被拒绝
    await expect(
      service.create(makeAuth({ isConfigAdmin: true }), {
        title: '非法注入密文',
        ops: [
          {
            op: 'mcp.server.upsert',
            code: 'erp',
            name: 'ERP',
            url: 'https://mcp.example.com',
            authType: 'bearer',
            authTokenEnc: 'forged-cipher',
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'CFG_VALIDATION_FAILED', httpStatus: 400 });

    // 合法提交 authToken：数据库落库密文，响应与查询不泄露明文或密文
    const created = await service.create(makeAuth({ isConfigAdmin: true }), {
      title: '注册外部 MCP',
      ops: [
        {
          op: 'mcp.server.upsert',
          code: 'erp',
          name: 'ERP',
          url: 'https://mcp.example.com',
          authType: 'bearer',
          authToken: 'sk-live-super-secret',
        },
      ],
    });
    const storedOp = (savedOps as Array<Record<string, unknown>>)[0];
    expect(storedOp?.authToken).toBeUndefined();
    expect(storedOp?.authTokenEnc).toBe('enc:sk-live-super-secret');

    const returnedOp = (created.changeset.opsJson as Array<Record<string, unknown>>)[0];
    expect(returnedOp?.authToken).toBeUndefined();
    expect(returnedOp?.authTokenEnc).toBeUndefined();
    expect(returnedOp?.hasAuthToken).toBe(true);

    const fetched = await service.getChangeset(makeAuth({ isConfigAdmin: true }), 'cs-1');
    const fetchedInverse = (fetched.inverseOps as Array<Record<string, unknown>>)[0];
    expect(fetchedInverse?.authTokenEnc).toBeUndefined();
    expect(fetchedInverse?.hasAuthToken).toBe(true);
  });

  it('ConfigExecutor：删除 Bearer 服务后的回滚可完整恢复密文；切 none 清空凭据、切 header 不复用旧 Bearer', async () => {
    const store = new Map<string, Record<string, unknown>>();
    const makeTx = () =>
      ({
        select: () => ({
          from: () => ({
            where: () => ({
              for: () => ({
                limit: async () => {
                  const row = store.get('erp');
                  return row ? [row] : [];
                },
              }),
            }),
          }),
        }),
        insert: () => ({
          values: async (val: Record<string, unknown>) => {
            store.set(String(val.code), { id: 'row-1', ...val });
          },
        }),
        update: () => ({
          set: (val: Record<string, unknown>) => ({
            where: async () => {
              const old = store.get('erp') ?? {};
              store.set('erp', { ...old, ...val });
            },
          }),
        }),
        delete: () => ({
          where: async () => {
            store.delete('erp');
          },
        }),
      }) as unknown as ConfigTransaction;

    const executor = new ConfigExecutor(aesStub);
    await executor.apply(makeTx(), {
      tenantId: 'tenant-1',
      actorId: 'user-1',
      version: 2,
      ops: [
        {
          op: 'mcp.server.upsert',
          code: 'erp',
          name: 'ERP',
          url: 'https://mcp.example.com',
          authType: 'bearer',
          authTokenEnc: 'enc:bearer-secret',
        } as AtomicOp,
      ],
    });
    expect(store.get('erp')?.authTokenEnc).toBe('enc:bearer-secret');

    // 删除并回滚：反向操作携带 authTokenEnc，可无报错恢复
    const removed = await executor.apply(makeTx(), {
      tenantId: 'tenant-1',
      actorId: 'user-1',
      version: 3,
      ops: [{ op: 'mcp.server.remove', code: 'erp' }],
    });
    expect(store.has('erp')).toBe(false);
    expect(removed.inverseOps[0]).toMatchObject({
      op: 'mcp.server.upsert',
      authType: 'bearer',
      authTokenEnc: 'enc:bearer-secret',
    });

    await executor.apply(makeTx(), {
      tenantId: 'tenant-1',
      actorId: 'user-1',
      version: 4,
      ops: removed.inverseOps,
    });
    expect(store.get('erp')?.authTokenEnc).toBe('enc:bearer-secret');

    // 从 bearer 切换到 header 且未传新 token：不得静默复用旧 bearer 密文
    await executor.apply(makeTx(), {
      tenantId: 'tenant-1',
      actorId: 'user-1',
      version: 5,
      ops: [
        {
          op: 'mcp.server.upsert',
          code: 'erp',
          name: 'ERP',
          url: 'https://mcp.example.com',
          authType: 'header',
          authHeaderName: 'X-Custom-Key',
        },
      ],
    });
    expect(store.get('erp')?.authTokenEnc).toBeNull();

    // 重新写 header token 再切换到 none：必须清空 authTokenEnc
    await executor.apply(makeTx(), {
      tenantId: 'tenant-1',
      actorId: 'user-1',
      version: 6,
      ops: [
        {
          op: 'mcp.server.upsert',
          code: 'erp',
          name: 'ERP',
          url: 'https://mcp.example.com',
          authType: 'header',
          authHeaderName: 'X-Custom-Key',
          authToken: 'header-secret',
        },
      ],
    });
    expect(store.get('erp')?.authTokenEnc).toBe('enc:header-secret');

    await executor.apply(makeTx(), {
      tenantId: 'tenant-1',
      actorId: 'user-1',
      version: 7,
      ops: [
        {
          op: 'mcp.server.upsert',
          code: 'erp',
          name: 'ERP',
          url: 'https://mcp.example.com',
          authType: 'none',
        },
      ],
    });
    expect(store.get('erp')?.authTokenEnc).toBeNull();
  });

  it('McpAuthGuard：认证失败按 IP 触发防爆破限流，批量请求按条数扣减 RPM', async () => {
    const limiter = new McpRateLimiterService();
    const keysService = {
      authenticate: vi.fn(async (token: string) => {
        if (token === 'valid') {
          return {
            auth: makeAuth(),
            key: { id: 'key-1', keyId: 'mk_live_1', rateLimitRpm: 5, allowedTools: [] },
          };
        }
        throw new Error('bad token');
      }),
    } as unknown as McpKeyService;
    const guard = new McpAuthGuard(keysService, limiter);

    const makeCtx = (token: string | undefined, body: unknown, ip = '10.0.0.1') => {
      const req = {
        ip,
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body,
      };
      const res = { header: vi.fn() };
      return {
        switchToHttp: () => ({
          getRequest: () => req,
          getResponse: () => res,
        }),
      } as unknown as ExecutionContext;
    };

    // 同一 IP 连续 20 次认证失败后触发 429
    for (let i = 0; i < 20; i += 1) {
      await expect(guard.canActivate(makeCtx('wrong', {}, '203.0.113.9'))).rejects.toThrow();
    }
    await expect(guard.canActivate(makeCtx('valid', {}, '203.0.113.9'))).rejects.toMatchObject({
      code: 'AUTH_RATE_LIMITED',
      httpStatus: 429,
    });

    // 3 条批量请求扣减 3 个额度（总限 5），第二次再发 3 条直接 429
    const batch = [
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
      { jsonrpc: '2.0', id: 3, method: 'ping' },
    ];
    expect(await guard.canActivate(makeCtx('valid', batch, '203.0.113.10'))).toBe(true);
    await expect(guard.canActivate(makeCtx('valid', batch, '203.0.113.10'))).rejects.toMatchObject({
      code: 'AUTH_RATE_LIMITED',
      httpStatus: 429,
    });
  });

  it('McpKeyService：非配置管理员不能吊销他人密钥', async () => {
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: 'key-other', userId: 'user-2', tenantId: 'tenant-1' }],
          }),
        }),
      }),
    } as unknown as Database;
    const service = new McpKeyService(
      db,
      {} as AuthRepository,
      { record: vi.fn(async () => undefined) } as unknown as AuditService,
    );
    await expect(
      service.revoke(makeAuth({ id: 'user-1', isConfigAdmin: false }), 'key-other'),
    ).rejects.toMatchObject({
      code: 'IAM_FORBIDDEN',
      httpStatus: 403,
    });
  });

  it('McpToolsService：幂等键复用但参数不一致返回 409，并发同参数重试只执行一次', async () => {
    const mem = new Map<string, unknown>();
    const cache = {
      get: vi.fn(async (key: string) => mem.get(key) ?? null),
      set: vi.fn(async (key: string, val: unknown) => {
        mem.set(key, val);
      }),
    } as unknown as PermissionCacheService;
    const approveMock = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return { taskId: '11111111-1111-4111-8111-111111111111', status: 'approved' };
    });
    const tools = new McpToolsService(
      {} as Database,
      {} as never,
      {} as never,
      { approve: approveMock } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      cache,
      {} as never,
    );

    const approveTool = tools.get('task_approve')!;
    const ctx = {
      auth: makeAuth(),
      apiKey: { id: 'k-1', keyId: 'mk_live_1', allowedTools: [] },
      traceId: 't-1',
    };
    const taskIdA = '11111111-1111-4111-8111-111111111111';
    const taskIdB = '22222222-2222-4222-8222-222222222222';
    const [r1, r2] = await Promise.all([
      approveTool.handler(
        ctx,
        approveTool.parse({ taskId: taskIdA, idempotencyKey: 'idem-key-123456' }),
      ),
      approveTool.handler(
        ctx,
        approveTool.parse({ taskId: taskIdA, idempotencyKey: 'idem-key-123456' }),
      ),
    ]);
    expect(approveMock).toHaveBeenCalledTimes(1);
    expect(r1).toEqual(r2);

    // 同一 idempotencyKey 换不同 taskId → 409 冲突
    await expect(
      approveTool.handler(
        ctx,
        approveTool.parse({ taskId: taskIdB, idempotencyKey: 'idem-key-123456' }),
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT', httpStatus: 409 });
  });
});
