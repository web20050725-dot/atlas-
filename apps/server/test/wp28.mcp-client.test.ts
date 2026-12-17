import { describe, expect, it, vi } from 'vitest';
import type { Database } from '../src/common/db/db';
import type { AesGcmService } from '../src/common/security/aes-gcm.service';
import type { AuditService } from '../src/modules/audit/audit.service';
import type { AuthContext } from '../src/modules/auth/auth.types';
import {
  filterExternalTools,
  McpClientService,
  type ExternalToolDescriptor,
} from '../src/modules/mcp/mcp-client.service';
import { McpRateLimiterService } from '../src/modules/mcp/mcp-rate-limiter.service';

function authStub(permissions: string[] = ['mcp:server:read']): AuthContext {
  return {
    tenant: { id: 'tenant-1' },
    currentUser: { id: 'user-1', permissions, isConfigAdmin: false },
    session: { ip: '127.0.0.1' },
    via: 'bearer',
  } as unknown as AuthContext;
}

function serverRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'server-row-1',
    tenantId: 'tenant-1',
    code: 'crm',
    name: '外部 CRM',
    url: 'https://mcp.example.com/mcp',
    transport: 'streamable_http',
    authType: 'none',
    authTokenEnc: null,
    authHeaderName: null,
    enabled: true,
    timeoutMs: 5000,
    toolPrefix: null,
    toolsJson: [],
    lastDiscoveredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function fakeDb(rows: unknown[], inserted: unknown[]) {
  return {
    select: () => ({
      from: () => ({
        where: () => {
          const promise = Promise.resolve(rows);
          return {
            limit: async () => rows,
            then: promise.then.bind(promise),
            catch: promise.catch.bind(promise),
            finally: promise.finally.bind(promise),
          };
        },
      }),
    }),
    insert: () => ({
      values: async (value: unknown) => {
        inserted.push(value);
      },
    }),
    update: () => ({
      set: () => ({
        where: async () => [],
      }),
    }),
  } as unknown as Database;
}

const aesStub = {
  decrypt: () => 'plain-token',
  encrypt: () => 'v1:enc',
} as unknown as AesGcmService;

function createService(
  rows: unknown[],
  inserted: unknown[],
  options?: ConstructorParameters<typeof McpClientService>[4],
) {
  const audit = { tryRecord: vi.fn(async () => undefined) } as unknown as AuditService;
  const limiter = new McpRateLimiterService();
  const service = new McpClientService(fakeDb(rows, inserted), aesStub, audit, limiter, options);
  return { service, limiter, audit };
}

function toolList(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, index) => ({
    name: `order_search_${index}`,
    description: `按订单查询 ${index}`,
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
  }));
}

describe('WP-28 外部 MCP 客户端', () => {
  it('filterExternalTools 按关键词过滤并裁剪到单轮上限', () => {
    const descriptors: ExternalToolDescriptor[] = Array.from({ length: 12 }, (_, index) => ({
      serverCode: 'crm',
      qualifiedName: `crm__tool_${index}`,
      name: `tool_${index}`,
      description: index < 4 ? '报表查询工具 report' : '其它工具',
      inputSchema: {},
    }));
    const matched = filterExternalTools(descriptors, 'report', 8);
    expect(matched).toHaveLength(4);
    expect(matched.every((tool) => tool.description.includes('report'))).toBe(true);
    expect(filterExternalTools(descriptors, '', 8)).toHaveLength(8);
    expect(filterExternalTools(descriptors, '', 50)).toHaveLength(8);
  });

  it('MCP-T04：load_tools 仅返回相关工具子集（≤8），记录追踪与限流计数', async () => {
    const inserted: unknown[] = [];
    const rows = [serverRow({ toolsJson: toolList(12) })];
    const { service, limiter } = createService(rows, inserted);

    const result = await service.loadTools(authStub(), 'order q');
    expect(result.limit).toBe(8);
    expect(result.totalCandidates).toBe(12);
    expect(result.tools.length).toBeLessThanOrEqual(8);
    expect(result.rateLimitCount).toBe(1);
    expect(limiter.peek('mcp:out:load:tenant-1')).toBe(1);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      direction: 'outbound',
      toolName: 'load_tools',
      ok: true,
    });

    const none = await service.loadTools(authStub(), '不存在的关键词');
    expect(none.tools).toHaveLength(0);
  });

  it('MCP-T04：invokeTool 通过 Streamable HTTP/SSE 调用外部工具并写追踪与限流计数', async () => {
    const inserted: unknown[] = [];
    const rows = [serverRow({ url: 'http://127.0.0.1:9000/mcp', toolsJson: toolList(2) })];
    const fetchImpl = vi.fn(async () => {
      return new Response(
        'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"ok"}]}}\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const { service, limiter, audit } = createService(rows, inserted, {
      allowHosts: ['127.0.0.1'],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const result = await service.invokeTool(authStub(), {
      serverCode: 'crm',
      toolName: 'order_search_0',
      arguments: { q: 'A-001' },
    });
    expect(result.serverCode).toBe('crm');
    expect(result.result).toEqual({ content: [{ type: 'text', text: 'ok' }] });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const requestInit = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(requestInit.redirect).toBe('error');
    const requestBody = JSON.parse(String(requestInit.body)) as {
      method: string;
      params: { name: string };
    };
    expect(requestBody.method).toBe('tools/call');
    expect(requestBody.params.name).toBe('order_search_0');
    expect(limiter.peek('mcp:out:tenant-1:crm')).toBe(1);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      direction: 'outbound',
      serverCode: 'crm',
      toolName: 'order_search_0',
      ok: true,
    });
    expect(audit.tryRecord).toHaveBeenCalledTimes(1);
  });

  it('MCP-T04：未发现的外部工具被拒绝（MCP_TOOL_NOT_FOUND）', async () => {
    const inserted: unknown[] = [];
    const rows = [serverRow({ toolsJson: toolList(1) })];
    const { service } = createService(rows, inserted, {
      allowHosts: ['127.0.0.1'],
      fetchImpl: (async () => new Response('{}')) as unknown as typeof fetch,
    });
    await expect(
      service.invokeTool(authStub(), {
        serverCode: 'crm',
        toolName: 'missing_tool',
        arguments: {},
      }),
    ).rejects.toMatchObject({ code: 'MCP_TOOL_NOT_FOUND' });
  });

  it('MCP-T03：未放行的回环地址在出站前被 SSRF 守卫拦截，不发起 fetch', async () => {
    const inserted: unknown[] = [];
    const rows = [serverRow({ url: 'http://127.0.0.1:9000/mcp', toolsJson: toolList(1) })];
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const { service } = createService(rows, inserted, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(
      service.invokeTool(authStub(), {
        serverCode: 'crm',
        toolName: 'order_search_0',
        arguments: {},
      }),
    ).rejects.toMatchObject({ code: 'MCP_OUTBOUND_BLOCKED', httpStatus: 400 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('discoverTools 解析 JSON 与 SSE 两种 Streamable HTTP 响应', async () => {
    const inserted: unknown[] = [];
    const localServer = serverRow({ url: 'http://127.0.0.1:9000/mcp' });
    const rows = [localServer];
    const jsonFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object' } }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    const first = createService(rows, inserted, {
      allowHosts: ['127.0.0.1'],
      fetchImpl: jsonFetch as unknown as typeof fetch,
    });
    const discovered = await first.service.discoverTools(localServer as never);
    expect(discovered).toEqual([
      { name: 'echo', description: '回显', inputSchema: { type: 'object' } },
    ]);

    const sseFetch = vi.fn(
      async () =>
        new Response(
          'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"sse_tool","description":"SSE"}]}}\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    const second = createService(rows, inserted, {
      allowHosts: ['127.0.0.1'],
      fetchImpl: sseFetch as unknown as typeof fetch,
    });
    const sseDiscovered = await second.service.discoverTools(localServer as never);
    expect(sseDiscovered[0]?.name).toBe('sse_tool');
  });

  it('无 mcp:server:read 权限调用 loadTools / invokeTool 返回 403', async () => {
    const inserted: unknown[] = [];
    const rows = [serverRow({ toolsJson: toolList(1) })];
    const { service } = createService(rows, inserted);
    await expect(service.loadTools(authStub([]), 'order')).rejects.toMatchObject({
      code: 'IAM_FORBIDDEN',
      httpStatus: 403,
    });
    await expect(
      service.invokeTool(authStub([]), {
        serverCode: 'crm',
        toolName: 'order_search_0',
        arguments: {},
      }),
    ).rejects.toMatchObject({ code: 'IAM_FORBIDDEN', httpStatus: 403 });
  });

  it('生效 toolPrefix、已发现的空工具服务不反复触发懒发现、超限响应体被拒绝', async () => {
    const inserted: unknown[] = [];
    const fetchImpl = vi.fn(async () => new Response('x'.repeat(2 * 1024 * 1024 + 10)));
    const rows = [
      serverRow({
        code: 'crm',
        url: 'http://127.0.0.1:9000/mcp',
        toolPrefix: 'ext_crm',
        toolsJson: toolList(1),
        lastDiscoveredAt: new Date(),
      }),
      serverRow({
        id: 'server-row-2',
        code: 'empty_srv',
        url: 'http://127.0.0.1:9001/mcp',
        toolsJson: [],
        lastDiscoveredAt: new Date(),
      }),
    ];
    const { service } = createService(rows, inserted, {
      allowHosts: ['127.0.0.1'],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const loaded = await service.loadTools(authStub(), 'order');
    expect(loaded.tools[0]?.qualifiedName).toBe('ext_crm__order_search_0');
    // empty_srv 的 lastDiscoveredAt 非空，不应触发出站懒发现
    expect(fetchImpl).not.toHaveBeenCalled();

    await expect(
      service.invokeTool(authStub(), {
        serverCode: 'crm',
        toolName: 'ext_crm__order_search_0',
        arguments: {},
      }),
    ).rejects.toMatchObject({ httpStatus: 502 });
  });
});
