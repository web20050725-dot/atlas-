import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  createdAtColumn,
  emptyJsonArray,
  emptyTextArray,
  idColumn,
  updatedAtColumn,
} from './shared';
import { tenants } from './system';
import { users } from './auth';

/** MCP Server 访问密钥：绑定真实用户，继承其功能权限、数据范围与字段权限。 */
export const mcpApiKeys = pgTable(
  'mcp_api_keys',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    name: text('name').notNull(),
    keyId: text('key_id').notNull().unique(),
    secretHash: text('secret_hash').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    allowedTools: text('allowed_tools').array().notNull().default(emptyTextArray),
    rateLimitRpm: integer('rate_limit_rpm').notNull().default(120),
    status: text('status').notNull().default('active'),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    tenantStatusIdx: index('ix_mcp_api_keys_tenant').on(table.tenantId, table.status),
  }),
);

/** 外部 MCP 服务注册表（仅通过变更集 `mcp.server.upsert` / `mcp.server.remove` 修改）。 */
export const mcpServers = pgTable(
  'mcp_servers',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    url: text('url').notNull(),
    transport: text('transport').notNull().default('streamable_http'),
    authType: text('auth_type').notNull().default('none'),
    authTokenEnc: text('auth_token_enc'),
    authHeaderName: text('auth_header_name'),
    enabled: boolean('enabled').notNull().default(true),
    timeoutMs: integer('timeout_ms').notNull().default(15000),
    toolPrefix: text('tool_prefix'),
    toolsJson: jsonb('tools_json').$type<unknown[]>().notNull().default(emptyJsonArray),
    lastDiscoveredAt: timestamp('last_discovered_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('mcp_servers_tenant_code_unique').on(table.tenantId, table.code),
  }),
);

/** MCP 写工具草稿：外部客户端先生成草稿，再由显式确认工具在 15 分钟内落库。 */
export const mcpRecordDrafts = pgTable(
  'mcp_record_drafts',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    apiKeyId: uuid('api_key_id'),
    objectCode: text('object_code').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    tenantUserIdx: index('ix_mcp_record_drafts_tenant_user').on(
      table.tenantId,
      table.userId,
      table.createdAt,
    ),
  }),
);

/** MCP 入站/出站调用追踪（调用审计与限流统计依据）。 */
export const mcpCallLogs = pgTable(
  'mcp_call_logs',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    direction: text('direction').notNull(),
    toolName: text('tool_name').notNull(),
    serverCode: text('server_code'),
    userId: uuid('user_id'),
    apiKeyId: uuid('api_key_id'),
    ok: boolean('ok').notNull().default(true),
    durationMs: integer('duration_ms').notNull().default(0),
    errorCode: text('error_code'),
    traceId: text('trace_id'),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    tenantCreatedIdx: index('ix_mcp_call_logs_tenant_created').on(table.tenantId, table.createdAt),
  }),
);
