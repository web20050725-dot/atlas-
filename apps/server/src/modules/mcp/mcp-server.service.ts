import { Inject, Injectable } from '@nestjs/common';
import { ZodError } from 'zod';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { mcpCallLogs } from '../../common/db/schema/mcp';
import type { AuthContext } from '../auth/auth.types';
import { McpToolsService, type McpToolContext } from './mcp-tools.service';
import { mcpRpcEnvelopeSchema } from './mcp.schemas';

export const MCP_PROTOCOL_VERSIONS = [
  '2026-07-28',
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;
export const MCP_DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const MCP_MIN_PROTOCOL_VERSION = '2024-11-05';
const ISO_DATE_VERSION_RE = /^\d{4}-\d{2}-\d{2}$/;

function isAcceptedProtocolVersion(version: string): boolean {
  if ((MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version)) return true;
  return ISO_DATE_VERSION_RE.test(version) && version >= MCP_MIN_PROTOCOL_VERSION;
}

function negotiateProtocolVersion(requested: string): string {
  if ((MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) return requested;
  return MCP_DEFAULT_PROTOCOL_VERSION;
}
export const MCP_SERVER_INFO = { name: 'atlas-mcp', version: '1.0.0' } as const;
/** 单次 JSON-RPC 批量请求允许的最大消息条数，防止借批处理绕过速率限制。 */
export const MCP_MAX_BATCH_SIZE = 20;

export const MCP_ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export interface McpSessionContext {
  auth: AuthContext;
  apiKey: { id: string; keyId: string; allowedTools: string[] };
  traceId: string;
}

export interface McpHandleResult {
  status: number;
  body: JsonRpcResponse | JsonRpcResponse[] | null;
  protocolVersion?: string;
}

class JsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

function errorResponse(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  };
}

function asParams(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function jsonRpcToolResult(result: unknown, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(result ?? null) }],
    structuredContent: result ?? null,
    isError,
  };
}

/**
 * MCP Server 协议层：实现 MCP 2024-11-05 与 2025-03-26 的 Streamable HTTP JSON-RPC 子集
 * （initialize / ping / tools.list / tools.call / resources.list / resources.read）。
 * 无状态模式：不签发 Mcp-Session-Id，每个请求独立鉴权。
 */
@Injectable()
export class McpServerService {
  constructor(
    @Inject(McpToolsService) private readonly tools: McpToolsService,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  capabilities(protocolVersion: string) {
    return {
      protocolVersion,
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      },
      serverInfo: MCP_SERVER_INFO,
      instructions:
        'Atlas MCP Server：全部工具以绑定用户的权限与数据范围执行；写操作需先创建草稿/确认或携带幂等键，不提供配置发布工具。',
    };
  }

  /**
   * 处理单条或批量 JSON-RPC 2.0 消息。
   * 协议层错误（非法信封/版本/方法/参数）返回 JSON-RPC error；工具业务错误使用
   * MCP 规范的 isError 结果，工具成功与失败均写入 mcp_call_logs 追踪。
   */
  async handle(
    context: McpSessionContext,
    body: unknown,
    protocolHeader?: string,
  ): Promise<McpHandleResult> {
    if (protocolHeader && !isAcceptedProtocolVersion(protocolHeader.trim())) {
      return {
        status: 400,
        body: errorResponse(
          null,
          MCP_ERROR_CODES.INVALID_REQUEST,
          `Unsupported MCP-Protocol-Version: ${protocolHeader}`,
        ),
      };
    }

    if (Array.isArray(body)) {
      if (body.length === 0) {
        return {
          status: 400,
          body: errorResponse(
            null,
            MCP_ERROR_CODES.INVALID_REQUEST,
            'Invalid Request: empty batch',
          ),
        };
      }
      if (body.length > MCP_MAX_BATCH_SIZE) {
        return {
          status: 400,
          body: errorResponse(
            null,
            MCP_ERROR_CODES.INVALID_REQUEST,
            `Invalid Request: batch size exceeds limit (${MCP_MAX_BATCH_SIZE})`,
          ),
        };
      }
      const responses: JsonRpcResponse[] = [];
      for (const item of body) {
        const response = await this.handleSingle(context, item);
        if (response) responses.push(response);
      }
      return { status: 200, body: responses.length > 0 ? responses : null };
    }

    const response = await this.handleSingle(context, body);
    if (!response) return { status: 202, body: null };
    const isError = Boolean(response.error);
    return {
      status: isError && response.error?.code === MCP_ERROR_CODES.INVALID_REQUEST ? 400 : 200,
      body: response,
    };
  }

  private async handleSingle(
    context: McpSessionContext,
    rawMessage: unknown,
  ): Promise<JsonRpcResponse | null> {
    if (!rawMessage || typeof rawMessage !== 'object' || Array.isArray(rawMessage)) {
      return errorResponse(null, MCP_ERROR_CODES.INVALID_REQUEST, 'Invalid Request');
    }
    const rawId = (rawMessage as { id?: unknown }).id;
    const id: string | number | null =
      typeof rawId === 'string' || typeof rawId === 'number' || rawId === null ? rawId : null;
    const isNotification = !('id' in (rawMessage as Record<string, unknown>));

    let envelope;
    try {
      envelope = mcpRpcEnvelopeSchema.parse(rawMessage);
    } catch {
      return errorResponse(id, MCP_ERROR_CODES.INVALID_REQUEST, 'Invalid Request');
    }

    try {
      const result = await this.dispatch(context, envelope.method, envelope.params);
      if (isNotification || envelope.id === undefined) return null;
      return { jsonrpc: '2.0', id: envelope.id ?? null, result };
    } catch (error) {
      if (error instanceof JsonRpcError) {
        if (isNotification) return null;
        return errorResponse(envelope.id ?? null, error.code, error.message, error.data);
      }
      if (error instanceof ZodError) {
        return errorResponse(
          envelope.id ?? null,
          MCP_ERROR_CODES.INVALID_PARAMS,
          '参数校验失败',
          error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
        );
      }
      return errorResponse(envelope.id ?? null, MCP_ERROR_CODES.INTERNAL_ERROR, '服务器内部错误');
    }
  }

  private async dispatch(
    context: McpSessionContext,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    const data = asParams(params);
    switch (method) {
      case 'initialize': {
        const requested = data.protocolVersion;
        if (typeof requested !== 'string' || !isAcceptedProtocolVersion(requested.trim())) {
          throw new JsonRpcError(
            MCP_ERROR_CODES.INVALID_PARAMS,
            `Unsupported protocol version: ${String(requested)}`,
            { supported: [...MCP_PROTOCOL_VERSIONS] },
          );
        }
        return this.capabilities(negotiateProtocolVersion(requested.trim()));
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
      case 'ping':
        return {};
      case 'tools/list': {
        const allow = context.apiKey.allowedTools;
        const visibleTools =
          allow.length > 0
            ? this.tools.describe().filter((tool) => allow.includes(tool.name))
            : this.tools.describe();
        return { tools: visibleTools.map(toMcpToolDescriptor) };
      }
      case 'tools/call':
        return this.toolsCall(context, data);
      case 'resources/list':
        return {
          resources: [
            { uri: 'oa://user/me', name: '当前用户与权限概览', mimeType: 'application/json' },
            { uri: 'oa://user/data-scope', name: '当前用户数据范围', mimeType: 'application/json' },
            { uri: 'oa://objects', name: '可读业务对象列表', mimeType: 'application/json' },
          ],
        };
      case 'resources/read':
        return this.resourcesRead(context, data);
      default:
        throw new JsonRpcError(MCP_ERROR_CODES.METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  private async resourcesRead(context: McpSessionContext, params: Record<string, unknown>) {
    const uri = typeof params.uri === 'string' ? params.uri : '';
    const toolName =
      uri === 'oa://user/me'
        ? 'who_am_i'
        : uri === 'oa://user/data-scope'
          ? 'my_data_scope'
          : uri === 'oa://objects'
            ? 'object_list'
            : null;
    if (!toolName) {
      throw new JsonRpcError(MCP_ERROR_CODES.INVALID_PARAMS, `Unknown resource uri: ${uri}`);
    }
    if (context.apiKey.allowedTools.length > 0 && !context.apiKey.allowedTools.includes(toolName)) {
      await this.logCall(
        context,
        `resource:${toolName}`,
        false,
        0,
        ERROR_CODES.MCP_TOOL_FORBIDDEN,
        null,
      );
      throw new JsonRpcError(MCP_ERROR_CODES.INVALID_PARAMS, `密钥未授权读取资源：${uri}`, {
        code: ERROR_CODES.MCP_TOOL_FORBIDDEN,
      });
    }
    const tool = this.tools.get(toolName);
    if (!tool) throw new JsonRpcError(MCP_ERROR_CODES.INTERNAL_ERROR, 'Tool registry missing');
    const startedAt = Date.now();
    try {
      const result = await tool.handler(
        {
          auth: context.auth,
          apiKey: context.apiKey,
          traceId: context.traceId,
        },
        tool.parse({}),
      );
      await this.logCall(context, `resource:${toolName}`, true, Date.now() - startedAt, null, null);
      return {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(result) }],
      };
    } catch (error) {
      const code = error instanceof AppException ? error.code : ERROR_CODES.INTERNAL_ERROR;
      await this.logCall(
        context,
        `resource:${toolName}`,
        false,
        Date.now() - startedAt,
        code,
        null,
      );
      throw error;
    }
  }

  private async toolsCall(context: McpSessionContext, params: Record<string, unknown>) {
    const name = typeof params.name === 'string' ? params.name : '';
    const args = params.arguments === undefined ? {} : params.arguments;
    if (!name) {
      throw new JsonRpcError(MCP_ERROR_CODES.INVALID_PARAMS, 'tools/call 缺少工具名称 name');
    }
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      throw new JsonRpcError(MCP_ERROR_CODES.INVALID_PARAMS, 'tools/call 的 arguments 必须是对象');
    }
    const tool = this.tools.get(name);
    if (!tool) {
      await this.logCall(context, name, false, 0, ERROR_CODES.MCP_TOOL_NOT_FOUND, null);
      throw new JsonRpcError(MCP_ERROR_CODES.INVALID_PARAMS, `未知工具：${name}`, {
        code: ERROR_CODES.MCP_TOOL_NOT_FOUND,
      });
    }
    if (context.apiKey.allowedTools.length > 0 && !context.apiKey.allowedTools.includes(name)) {
      await this.logCall(context, name, false, 0, ERROR_CODES.MCP_TOOL_FORBIDDEN, null);
      throw new JsonRpcError(MCP_ERROR_CODES.INVALID_PARAMS, `密钥未授权调用工具：${name}`, {
        code: ERROR_CODES.MCP_TOOL_FORBIDDEN,
      });
    }

    const startedAt = Date.now();
    const toolContext: McpToolContext = {
      auth: context.auth,
      apiKey: context.apiKey,
      traceId: context.traceId,
    };
    let parsedArgs: unknown;
    try {
      // enforce 模式：严格按工具参数 schema 校验，拒绝未知字段与类型不匹配。
      parsedArgs = tool.parse(args);
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      await this.logCall(context, name, false, durationMs, ERROR_CODES.VALIDATION_FAILED, null);
      if (error instanceof ZodError) {
        throw new JsonRpcError(
          MCP_ERROR_CODES.INVALID_PARAMS,
          '参数校验失败',
          error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
        );
      }
      throw error;
    }

    try {
      const result = await tool.handler(toolContext, parsedArgs);
      const durationMs = Date.now() - startedAt;
      await this.logCall(context, name, true, durationMs, null, null);
      if (tool.write) {
        await this.tools.auditToolCall(toolContext, name, true, { durationMs });
      }
      return jsonRpcToolResult(result);
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const code = error instanceof AppException ? error.code : ERROR_CODES.INTERNAL_ERROR;
      const message = error instanceof AppException ? error.message : '工具执行失败';
      const details = error instanceof AppException ? error.details : undefined;
      await this.logCall(context, name, false, durationMs, code, null);
      if (tool.write) {
        await this.tools.auditToolCall(toolContext, name, false, { durationMs, errorCode: code });
      }
      return jsonRpcToolResult(
        { code, message, ...(details === undefined ? {} : { details }) },
        true,
      );
    }
  }

  private async logCall(
    context: McpSessionContext,
    toolName: string,
    ok: boolean,
    durationMs: number,
    errorCode: string | null,
    serverCode: string | null,
  ): Promise<void> {
    try {
      await this.db.insert(mcpCallLogs).values({
        tenantId: context.auth.tenant.id,
        direction: 'inbound',
        toolName,
        serverCode,
        userId: context.auth.currentUser.id,
        apiKeyId: context.apiKey.id,
        ok,
        durationMs,
        errorCode,
        traceId: context.traceId,
      });
    } catch {
      // 调用追踪为尽最大努力写入，不让已提交的业务结果因日志异常转成 500
    }
  }

  status() {
    return {
      endpoint: '/api/v1/mcp/stream',
      transport: 'streamable_http',
      stateless: true,
      protocolVersions: [...MCP_PROTOCOL_VERSIONS],
      defaultProtocolVersion: MCP_DEFAULT_PROTOCOL_VERSION,
      serverInfo: MCP_SERVER_INFO,
      tools: this.tools.describe(),
    };
  }
}

function toMcpToolDescriptor(tool: {
  name: string;
  title: string;
  description: string;
  write: boolean;
  inputSchema: Record<string, unknown>;
}) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: { readOnlyHint: !tool.write, destructiveHint: false, idempotentHint: !tool.write },
  };
}
