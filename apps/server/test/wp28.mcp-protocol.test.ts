import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Database } from '../src/common/db/db';
import type { AuthContext } from '../src/modules/auth/auth.types';
import { McpServerService, type McpSessionContext } from '../src/modules/mcp/mcp-server.service';
import { McpToolsService } from '../src/modules/mcp/mcp-tools.service';

function authStub(): AuthContext {
  return {
    tenant: { id: 'tenant-1' },
    currentUser: { id: 'user-1' },
    session: { ip: '127.0.0.1' },
  } as unknown as AuthContext;
}

function context(allowedTools: string[] = []): McpSessionContext {
  return {
    auth: authStub(),
    apiKey: { id: 'key-row-1', keyId: 'mk_live_test', allowedTools },
    traceId: 'trace-1',
  };
}

function fakeDb() {
  const rows: unknown[] = [];
  return {
    rows,
    db: {
      insert: () => ({
        values: async (value: unknown) => {
          rows.push(value);
        },
      }),
    } as unknown as Database,
  };
}

const echoSchema = z.object({ text: z.string().min(1) }).strict();

function fakeTools(overrides?: { audit?: ReturnType<typeof vi.fn> }) {
  const audit = overrides?.audit ?? vi.fn(async () => undefined);
  const tools = [
    {
      name: 'echo',
      title: 'Echo',
      description: '回显文本',
      write: false,
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      parse: (args: unknown) => echoSchema.parse(args),
      handler: async (_ctx: unknown, args: unknown) => ({
        echoed: (args as { text: string }).text,
      }),
    },
    {
      name: 'write_thing',
      title: 'Write',
      description: '写操作',
      write: true,
      inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
      parse: (args: unknown) => z.object({ name: z.string() }).strict().parse(args),
      handler: async () => ({ created: true }),
    },
  ];
  const registry = new Map(tools.map((tool) => [tool.name, tool]));
  const resourceStub = {
    name: 'who_am_i',
    title: 'Who',
    description: 'stub',
    write: false,
    inputSchema: { type: 'object', properties: {} },
    parse: (args: unknown) =>
      z
        .object({})
        .strict()
        .parse(args ?? {}),
    handler: async () => ({ user: { id: 'user-1' } }),
  };
  const service = {
    describe: () =>
      tools.map(({ name, title, description, write, inputSchema }) => ({
        name,
        title,
        description,
        write,
        inputSchema,
      })),
    get: (name: string) => registry.get(name) ?? (name === 'who_am_i' ? resourceStub : null),
    auditToolCall: audit,
  };
  return { service: service as unknown as McpToolsService, audit };
}

describe('WP-28 MCP 工具目录与协议', () => {
  it('MCP-T02：工具目录不暴露配置发布类工具，写工具带确认/幂等语义', () => {
    const catalog = new McpToolsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const tools = catalog.describe();
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'who_am_i',
        'my_data_scope',
        'record_list',
        'record_create_draft',
        'record_confirm_draft',
        'task_list',
        'task_approve',
        'task_reject',
        'report_query',
        'kb_search',
        'inventory_balances',
      ]),
    );
    for (const name of names) {
      expect(name).not.toMatch(/(config|changeset|publish|rollback|plugin|role|system)/i);
    }
    const writeTools = tools
      .filter((tool) => tool.write)
      .map((tool) => tool.name)
      .sort();
    expect(writeTools).toEqual([
      'record_confirm_draft',
      'record_create_draft',
      'task_approve',
      'task_reject',
    ]);
    const recordDraft = catalog.get('record_create_draft');
    expect(recordDraft?.description).toContain('record_confirm_draft');
    const recordList = catalog.get('record_list');
    expect(() => recordList?.parse({ objectCode: 'work_order', unknownField: true })).toThrow();
    expect(recordList?.parse({ objectCode: 'work_order' })).toMatchObject({
      page: 1,
      pageSize: 20,
    });
    expect(catalog.list()).toHaveLength(names.length);
  });

  it('MCP-T01：支持 2025-03-26 与 2024-11-05 协议版本，非法版本与非法请求头被明确拒绝', async () => {
    const { db } = fakeDb();
    const { service } = fakeTools();
    const server = new McpServerService(service, db);

    for (const version of ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']) {
      const response = await server.handle(context(), {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: version, clientInfo: { name: 'test', version: '1.0.0' } },
      });
      expect(response.status).toBe(200);
      const body = response.body as { result: { protocolVersion: string } };
      expect(body.result.protocolVersion).toBe(version);
    }

    // 未来新版本客户端按 MCP 规范协商回落到服务端默认支持版本
    const futureNegotiated = await server.handle(context(), {
      jsonrpc: '2.0',
      id: 11,
      method: 'initialize',
      params: { protocolVersion: '2027-01-01', clientInfo: { name: 'future-client', version: '1.0.0' } },
    });
    expect(futureNegotiated.status).toBe(200);
    expect((futureNegotiated.body as { result: { protocolVersion: string } }).result.protocolVersion).toBe(
      '2025-03-26',
    );

    const unsupported = await server.handle(context(), {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '1999-01-01' },
    });
    expect((unsupported.body as { error: { code: number } }).error.code).toBe(-32602);

    const badHeader = await server.handle(
      context(),
      { jsonrpc: '2.0', id: 3, method: 'ping' },
      '1900-01-01',
    );
    expect(badHeader.status).toBe(400);
    expect((badHeader.body as { error: { code: number } }).error.code).toBe(-32600);

    const notification = await server.handle(context(), {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(notification.status).toBe(202);
    expect(notification.body).toBeNull();
  });

  it('enforce 模式：非法参数、未知工具、未授权工具被 JSON-RPC -32602 拦截', async () => {
    const { db, rows } = fakeDb();
    const { service, audit } = fakeTools();
    const server = new McpServerService(service, db);

    const invalidParams = await server.handle(context(), {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'echo', arguments: { text: 123 } },
    });
    expect((invalidParams.body as { error: { code: number } }).error.code).toBe(-32602);

    const extraField = await server.handle(context(), {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'echo', arguments: { text: 'hi', extra: 1 } },
    });
    expect((extraField.body as { error: { code: number } }).error.code).toBe(-32602);

    const unknown = await server.handle(context(), {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'no_such_tool', arguments: {} },
    });
    expect(
      (unknown.body as { error: { code: number; data: { code: string } } }).error.data.code,
    ).toBe('MCP_TOOL_NOT_FOUND');

    const denied = await server.handle(context(['echo']), {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'write_thing', arguments: { name: 'x' } },
    });
    expect(
      (denied.body as { error: { code: number; data: { code: string } } }).error.data.code,
    ).toBe('MCP_TOOL_FORBIDDEN');

    expect(rows).toHaveLength(4);
    expect(audit).not.toHaveBeenCalled();
  });

  it('tools/call 成功返回 content/structuredContent，写工具调用审计并记录调用日志', async () => {
    const { db, rows } = fakeDb();
    const { service, audit } = fakeTools();
    const server = new McpServerService(service, db);

    const read = await server.handle(context(), {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'echo', arguments: { text: 'hello' } },
    });
    const readBody = read.body as {
      result: {
        content: Array<{ text: string }>;
        structuredContent: { echoed: string };
        isError: boolean;
      };
    };
    expect(readBody.result.isError).toBe(false);
    expect(readBody.result.structuredContent).toEqual({ echoed: 'hello' });
    expect(JSON.parse(readBody.result.content[0]?.text ?? '{}')).toEqual({ echoed: 'hello' });
    expect(audit).not.toHaveBeenCalled();

    const write = await server.handle(context(), {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'write_thing', arguments: { name: 'a' } },
    });
    expect((write.body as { result: { isError: boolean } }).result.isError).toBe(false);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => (row as { direction: string }).direction === 'inbound')).toBe(true);
  });

  it('tools/list 与 resources 暴露只读身份/对象资源（MCP-T01）', async () => {
    const { db } = fakeDb();
    const { service } = fakeTools();
    const server = new McpServerService(service, db);

    const listed = await server.handle(context(), { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const tools = (
      listed.body as {
        result: { tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }> };
      }
    ).result.tools;
    expect(tools.map((tool) => tool.name)).toEqual(['echo', 'write_thing']);
    expect(tools[0]?.annotations.readOnlyHint).toBe(true);
    expect(tools[1]?.annotations.readOnlyHint).toBe(false);

    const resources = await server.handle(context(), {
      jsonrpc: '2.0',
      id: 2,
      method: 'resources/list',
    });
    const uris = (
      resources.body as { result: { resources: Array<{ uri: string }> } }
    ).result.resources.map((item) => item.uri);
    expect(uris).toEqual(['oa://user/me', 'oa://user/data-scope', 'oa://objects']);

    const readResource = await server.handle(context(), {
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: 'oa://user/me' },
    });
    const resourceBody = readResource.body as {
      result: { contents: Array<{ uri: string; text: string }> };
    };
    expect(resourceBody.result.contents[0]?.uri).toBe('oa://user/me');
    expect(JSON.parse(resourceBody.result.contents[0]?.text ?? '{}')).toEqual({
      user: { id: 'user-1' },
    });
  });

  it('批量请求逐条响应，未知方法返回 -32601', async () => {
    const { db } = fakeDb();
    const { service } = fakeTools();
    const server = new McpServerService(service, db);
    const batch = await server.handle(context(), [
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'unknown/method' },
    ]);
    expect(Array.isArray(batch.body)).toBe(true);
    const items = batch.body as Array<{ id: number; error?: { code: number } }>;
    expect(items).toHaveLength(2);
    expect(items[0]?.id).toBe(1);
    expect(items[1]?.error?.code).toBe(-32601);
  });

  it('审查加固：tools/list 与 resources/read 遵守 allowedTools 白名单、批量限长、日志失败不阻断写结果', async () => {
    const { db, rows } = fakeDb();
    const { service } = fakeTools();
    const server = new McpServerService(service, db);

    // tools/list 仅展示允许列表内的工具
    const filteredList = await server.handle(context(['echo']), {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const visibleNames = (
      filteredList.body as { result: { tools: Array<{ name: string }> } }
    ).result.tools.map((tool) => tool.name);
    expect(visibleNames).toEqual(['echo']);

    // resources/read 同样遵守 allowedTools 并写调用日志
    const blockedResource = await server.handle(context(['echo']), {
      jsonrpc: '2.0',
      id: 2,
      method: 'resources/read',
      params: { uri: 'oa://user/me' },
    });
    expect((blockedResource.body as { error: { data: { code: string } } }).error.data.code).toBe(
      'MCP_TOOL_FORBIDDEN',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ toolName: 'resource:who_am_i', ok: false });

    // 超出 20 条的批量请求被 400 拒绝
    const hugeBatch = Array.from({ length: 21 }, (_, idx) => ({
      jsonrpc: '2.0',
      id: idx + 1,
      method: 'ping',
    }));
    const rejected = await server.handle(context(), hugeBatch);
    expect(rejected.status).toBe(400);

    // logCall 异常不影响已成功的 tools/call 结果
    const brokenLogDb = {
      insert: () => ({
        values: async () => {
          throw new Error('log write failed');
        },
      }),
    } as unknown as Database;
    const resilientServer = new McpServerService(service, brokenLogDb);
    const okRes = await resilientServer.handle(context(), {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'echo', arguments: { text: 'safe' } },
    });
    expect((okRes.body as { result: { isError: boolean } }).result.isError).toBe(false);
  });
});
