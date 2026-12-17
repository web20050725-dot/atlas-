import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { mcpCallLogs, mcpServers } from '../../common/db/schema/mcp';
import { AesGcmService } from '../../common/security/aes-gcm.service';
import {
  assertOutboundUrlAllowed,
  MAX_OUTBOUND_RESPONSE_BYTES,
  parseOutboundAllowHosts,
  pinnedOutboundPost,
} from '../../common/security/outbound-url.guard';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { McpRateLimiterService } from './mcp-rate-limiter.service';

export const MCP_CLIENT_OPTIONS = Symbol('MCP_CLIENT_OPTIONS');

export interface McpClientOptions {
  /** 仅供测试注入：放行主机白名单与自定义 fetch。 */
  allowHosts?: readonly string[];
  fetchImpl?: typeof fetch;
}

export interface ExternalToolDescriptor {
  serverCode: string;
  qualifiedName: string;
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** 来自远端工具声明的只读提示；仅显式为 true 时视作只读，其余默认按写工具走确认边界。 */
  readOnlyHint?: boolean;
}

/** 单轮 load_tools 最多返回的外挂工具数（防止工具清单撑爆模型上下文）。 */
export const MAX_LOADED_TOOLS_PER_ROUND = 8;
/** 每个外部 MCP 服务的出站限流（次/分钟）。 */
export const MCP_OUTBOUND_RPM = 120;
const LOAD_TOOLS_SCOPE_RPM = 60;

type McpServerRow = typeof mcpServers.$inferSelect;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseSseOrJson(
  text: string,
  contentType: string,
  expectedId: number,
): Record<string, unknown> {
  if (contentType.includes('text/event-stream')) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    for (const line of dataLines) {
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (parsed.id === expectedId) return parsed;
      } catch {
        // 忽略 SSE 注释/心跳
      }
    }
    throw new AppException(
      ERROR_CODES.INTERNAL_ERROR,
      '外部 MCP 服务 SSE 响应缺少匹配的 JSON-RPC 结果',
      502,
    );
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new AppException(ERROR_CODES.INTERNAL_ERROR, '外部 MCP 服务返回了无法解析的响应', 502);
  }
}

/** 纯函数：按关键词过滤外部工具，保持服务发现顺序并裁剪到单轮上限。 */
export function filterExternalTools(
  tools: ExternalToolDescriptor[],
  query: string,
  limit = MAX_LOADED_TOOLS_PER_ROUND,
): ExternalToolDescriptor[] {
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
  const matched =
    tokens.length === 0
      ? tools
      : tools.filter((tool) => {
          const haystack =
            `${tool.qualifiedName} ${tool.name} ${tool.title ?? ''} ${tool.description}`.toLowerCase();
          return tokens.some((token) => haystack.includes(token));
        });
  const cap = Math.max(1, Math.min(limit, MAX_LOADED_TOOLS_PER_ROUND));
  return matched.slice(0, cap);
}

/**
 * 外部 MCP 客户端。
 * 服务注册信息只存于 mcp_servers（通过变更集 mcp.server.upsert/remove 维护），
 * 每次出站前都经过 SSRF 出站守卫，调用写入 mcp_call_logs 并计入限流统计。
 */
@Injectable()
export class McpClientService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AesGcmService) private readonly aes: AesGcmService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(McpRateLimiterService) private readonly rateLimiter: McpRateLimiterService,
    @Optional() @Inject(MCP_CLIENT_OPTIONS) private readonly options?: McpClientOptions,
  ) {}

  async listServers(auth: AuthContext) {
    assertPermission(auth.currentUser, 'mcp:server:read');
    const rows = await this.db
      .select()
      .from(mcpServers)
      .where(eq(mcpServers.tenantId, auth.tenant.id))
      .orderBy(desc(mcpServers.updatedAt));
    return { items: rows.map((row) => this.toServerDto(row)) };
  }

  async discover(auth: AuthContext, code: string) {
    assertPermission(auth.currentUser, 'mcp:server:write');
    const row = await this.findServer(auth.tenant.id, code);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '外部 MCP 服务不存在', 404);
    if (!row.enabled) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '外部 MCP 服务已停用', 400);
    }
    const tools = await this.discoverTools(row);
    await this.db
      .update(mcpServers)
      .set({ toolsJson: tools, lastDiscoveredAt: new Date(), updatedAt: new Date() })
      .where(and(eq(mcpServers.tenantId, auth.tenant.id), eq(mcpServers.id, row.id)));
    await this.audit.tryRecord({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      channel: auth.via,
      action: 'mcp.server.discover',
      targetType: 'mcp_server',
      targetId: row.code,
      detail: { toolCount: tools.length },
      result: 'ok',
      ip: auth.session.ip,
    });
    return { code: row.code, tools: this.toDescriptorList(row, tools) };
  }

  /** 发现外部服务工具清单（tools/list），不落库，由调用方决定是否缓存。 */
  async discoverTools(row: McpServerRow): Promise<Array<Record<string, unknown>>> {
    const response = await this.rpc(row, 'tools/list', {});
    const result = asRecord(response.result);
    const rawTools = Array.isArray(result.tools) ? result.tools : [];
    return rawTools
      .map((raw): Record<string, unknown> | null => {
        const item = asRecord(raw);
        const name = typeof item.name === 'string' ? item.name.trim() : '';
        if (!name) return null;
        const annotations = asRecord(item.annotations);
        return {
          name,
          ...(typeof item.title === 'string' ? { title: item.title } : {}),
          description: typeof item.description === 'string' ? item.description : '',
          inputSchema: asRecord(item.inputSchema),
          ...(typeof annotations.readOnlyHint === 'boolean'
            ? { readOnlyHint: annotations.readOnlyHint }
            : {}),
        };
      })
      .filter((item): item is Record<string, unknown> => item !== null);
  }

  /**
   * 按需加载外部工具子集（action 智能体的 load_tools 语义）：
   * 校验 mcp:server:read → 汇总已启用服务 → 未发现过时懒发现并缓存 → 关键词过滤 → 单轮上限 8 个。
   */
  async loadTools(auth: AuthContext, query: string, limit = MAX_LOADED_TOOLS_PER_ROUND) {
    assertPermission(auth.currentUser, 'mcp:server:read');
    const rate = this.rateLimiter.consume(`mcp:out:load:${auth.tenant.id}`, LOAD_TOOLS_SCOPE_RPM);
    if (!rate.allowed) {
      throw new AppException(ERROR_CODES.AUTH_RATE_LIMITED, '外部工具加载调用过于频繁', 429, {
        retryAfterSec: rate.retryAfterSec,
      });
    }
    const startedAt = Date.now();
    const servers = await this.db
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.tenantId, auth.tenant.id), eq(mcpServers.enabled, true)));
    const loaded: ExternalToolDescriptor[] = [];
    for (const server of servers) {
      let tools = Array.isArray(server.toolsJson) ? server.toolsJson : [];
      if (tools.length === 0 && server.lastDiscoveredAt === null) {
        try {
          tools = await this.discoverTools(server);
          await this.db
            .update(mcpServers)
            .set({ toolsJson: tools, lastDiscoveredAt: new Date(), updatedAt: new Date() })
            .where(and(eq(mcpServers.tenantId, auth.tenant.id), eq(mcpServers.id, server.id)));
        } catch {
          // 单个外部服务不可用不影响其它服务按需加载
          continue;
        }
      }
      loaded.push(...this.toDescriptorList(server, tools));
    }
    const selected = filterExternalTools(loaded, query, limit);
    await this.logOutbound(auth, 'load_tools', null, true, Date.now() - startedAt, null, null);
    return {
      tools: selected,
      totalCandidates: loaded.length,
      limit: MAX_LOADED_TOOLS_PER_ROUND,
      rateLimitCount: rate.count,
    };
  }

  /** 调用已在 load_tools 中加载的外部工具；校验权限并拒绝未发现的工具名。 */
  async invokeTool(
    auth: AuthContext,
    input: { serverCode: string; toolName: string; arguments: Record<string, unknown> },
  ) {
    assertPermission(auth.currentUser, 'mcp:server:read');
    const row = await this.findServer(auth.tenant.id, input.serverCode);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '外部 MCP 服务不存在', 404);
    if (!row.enabled) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '外部 MCP 服务已停用', 400);
    }
    const cachedTools = Array.isArray(row.toolsJson) ? row.toolsJson : [];
    const target = this.toDescriptorList(row, cachedTools).find(
      (tool) =>
        tool.name === input.toolName ||
        tool.qualifiedName === input.toolName ||
        `${row.code}__${tool.name}` === input.toolName,
    );
    if (!target) {
      throw new AppException(
        ERROR_CODES.MCP_TOOL_NOT_FOUND,
        `外部服务 ${row.code} 未发现工具 ${input.toolName}`,
        404,
      );
    }

    const rate = this.rateLimiter.consume(
      `mcp:out:${auth.tenant.id}:${row.code}`,
      MCP_OUTBOUND_RPM,
    );
    if (!rate.allowed) {
      await this.logOutbound(
        auth,
        input.toolName,
        row.code,
        false,
        0,
        ERROR_CODES.AUTH_RATE_LIMITED,
        null,
      );
      throw new AppException(ERROR_CODES.AUTH_RATE_LIMITED, '外部 MCP 服务调用超过速率限制', 429, {
        retryAfterSec: rate.retryAfterSec,
        limitRpm: MCP_OUTBOUND_RPM,
      });
    }

    const startedAt = Date.now();
    try {
      const response = await this.rpc(row, 'tools/call', {
        name: target.name,
        arguments: input.arguments,
      });
      const errorObject = asRecord(response.error);
      if (response.error) {
        const message =
          typeof errorObject.message === 'string' ? errorObject.message : '外部工具调用失败';
        throw new AppException(ERROR_CODES.INTERNAL_ERROR, message, 502);
      }
      await this.logOutbound(
        auth,
        input.toolName,
        row.code,
        true,
        Date.now() - startedAt,
        null,
        null,
      );
      await this.audit.tryRecord({
        tenantId: auth.tenant.id,
        userId: auth.currentUser.id,
        channel: auth.via,
        action: 'mcp.outbound.call',
        targetType: 'mcp_server',
        targetId: row.code,
        detail: { toolName: input.toolName, rateLimitCount: rate.count },
        result: 'ok',
        ip: auth.session.ip,
      });
      return { serverCode: row.code, toolName: input.toolName, result: response.result ?? null };
    } catch (error) {
      const code = error instanceof AppException ? error.code : ERROR_CODES.INTERNAL_ERROR;
      await this.logOutbound(
        auth,
        input.toolName,
        row.code,
        false,
        Date.now() - startedAt,
        code,
        null,
      );
      throw error;
    }
  }

  /** 供测试读取最近出站限流计数。 */
  peekOutboundCount(tenantId: string, serverCode: string, now?: number): number {
    return this.rateLimiter.peek(`mcp:out:${tenantId}:${serverCode}`, now);
  }

  private toDescriptorList(
    row: Pick<McpServerRow, 'code' | 'toolPrefix'>,
    tools: unknown[],
  ): ExternalToolDescriptor[] {
    const prefix = row.toolPrefix?.trim() || row.code;
    return tools
      .map((raw) => {
        const item = asRecord(raw);
        const name = typeof item.name === 'string' ? item.name.trim() : '';
        if (!name) return null;
        const annotations = asRecord(item.annotations);
        const readOnlyHint =
          typeof item.readOnlyHint === 'boolean'
            ? item.readOnlyHint
            : typeof annotations.readOnlyHint === 'boolean'
              ? annotations.readOnlyHint
              : undefined;
        return {
          serverCode: row.code,
          qualifiedName: `${prefix}__${name}`,
          name,
          ...(typeof item.title === 'string' ? { title: item.title } : {}),
          description: typeof item.description === 'string' ? item.description : '',
          inputSchema: asRecord(item.inputSchema),
          ...(readOnlyHint !== undefined ? { readOnlyHint } : {}),
        } satisfies ExternalToolDescriptor;
      })
      .filter((item): item is ExternalToolDescriptor => item !== null);
  }

  private toServerDto(row: McpServerRow) {
    const tools = Array.isArray(row.toolsJson) ? row.toolsJson : [];
    return {
      code: row.code,
      name: row.name,
      url: row.url,
      transport: row.transport,
      authType: row.authType,
      authHeaderName: row.authHeaderName,
      hasAuthToken: Boolean(row.authTokenEnc),
      enabled: row.enabled,
      timeoutMs: row.timeoutMs,
      toolPrefix: row.toolPrefix,
      toolCount: tools.length,
      tools: tools.map((raw) => {
        const item = asRecord(raw);
        return {
          name: typeof item.name === 'string' ? item.name : '',
          description: typeof item.description === 'string' ? item.description : '',
        };
      }),
      lastDiscoveredAt: row.lastDiscoveredAt,
      updatedAt: row.updatedAt,
    };
  }

  private async findServer(tenantId: string, code: string): Promise<McpServerRow | null> {
    const rows = await this.db
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.tenantId, tenantId), eq(mcpServers.code, code)))
      .limit(1);
    return rows[0] ?? null;
  }

  private buildHeaders(row: McpServerRow): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (row.authType !== 'none' && row.authTokenEnc) {
      const token = this.aes.decrypt(row.authTokenEnc);
      if (row.authType === 'bearer') {
        headers.Authorization = `Bearer ${token}`;
      } else if (row.authType === 'header') {
        headers[row.authHeaderName || 'X-API-Key'] = token;
      }
    }
    return headers;
  }

  /** 发送 JSON-RPC 请求：生产默认走 IP 固定出站请求防 DNS Rebinding，禁止重定向并限制响应体大小。 */
  private async rpc(
    row: McpServerRow,
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const allowHosts = [...parseOutboundAllowHosts(), ...(this.options?.allowHosts ?? [])];
    const requestId = 1;
    const payload = JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params });

    if (this.options?.fetchImpl) {
      await assertOutboundUrlAllowed(row.url, { allowHosts });
      let response: Response;
      try {
        response = await this.options.fetchImpl(row.url, {
          method: 'POST',
          headers: this.buildHeaders(row),
          body: payload,
          redirect: 'error',
          signal: AbortSignal.timeout(row.timeoutMs),
        });
      } catch (error) {
        if (error instanceof AppException) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        throw new AppException(ERROR_CODES.INTERNAL_ERROR, `外部 MCP 服务调用失败：${reason}`, 502);
      }
      if (!response.ok) {
        throw new AppException(
          ERROR_CODES.INTERNAL_ERROR,
          `外部 MCP 服务返回 HTTP ${response.status}`,
          502,
        );
      }
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_OUTBOUND_RESPONSE_BYTES) {
        throw new AppException(
          ERROR_CODES.INTERNAL_ERROR,
          `外部 MCP 服务响应体超过上限（${MAX_OUTBOUND_RESPONSE_BYTES} 字节）`,
          502,
        );
      }
      const contentType = response.headers.get('content-type') ?? '';
      return parseSseOrJson(text, contentType, requestId);
    }

    const pinned = await pinnedOutboundPost(
      row.url,
      {
        headers: this.buildHeaders(row),
        body: payload,
        timeoutMs: row.timeoutMs,
        maxBytes: MAX_OUTBOUND_RESPONSE_BYTES,
      },
      { allowHosts },
    );
    if (!pinned.ok) {
      throw new AppException(
        ERROR_CODES.INTERNAL_ERROR,
        `外部 MCP 服务返回 HTTP ${pinned.status}`,
        502,
      );
    }
    return parseSseOrJson(pinned.text, pinned.contentType, requestId);
  }

  private async logOutbound(
    auth: AuthContext,
    toolName: string,
    serverCode: string | null,
    ok: boolean,
    durationMs: number,
    errorCode: string | null,
    traceId: string | null,
  ): Promise<void> {
    try {
      await this.db.insert(mcpCallLogs).values({
        tenantId: auth.tenant.id,
        direction: 'outbound',
        toolName,
        serverCode,
        userId: auth.currentUser.id,
        apiKeyId: null,
        ok,
        durationMs,
        errorCode,
        traceId,
      });
    } catch {
      // 出站追踪为尽最大努力写入，不让已完成调用因日志异常失败
    }
  }
}
