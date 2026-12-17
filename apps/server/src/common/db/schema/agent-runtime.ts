import {
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { emptyJsonArray, emptyTextArray, idColumn, createdAtColumn, updatedAtColumn } from './shared';
import { tenants } from './system';
import { users } from './auth';

/** WP-29：Agent 全链路运行追踪（聊天、办事、配置、访客客服）。 */
export const agentRuns = pgTable('agent_runs', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userId: uuid('user_id').references(() => users.id),
  conversationId: uuid('conversation_id'),
  messageId: uuid('message_id'),
  mode: text('mode').notNull(),
  channel: text('channel').notNull().default('web'),
  status: text('status').notNull().default('running'),
  inputSummary: text('input_summary'),
  stepsJson: jsonb('steps_json').$type<unknown[]>().notNull().default(emptyJsonArray),
  model: text('model'),
  failoverUsed: boolean('failover_used').notNull().default(false),
  toolCallCount: integer('tool_call_count').notNull().default(0),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  latencyMs: integer('latency_ms').notNull().default(0),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  traceId: text('trace_id'),
  createdAt: createdAtColumn(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});

/** WP-29：对外访客 AI 客服配置（每个租户一条）。 */
export const guestSupportConfigs = pgTable(
  'guest_support_configs',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    shareKey: text('share_key').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    title: text('title').notNull().default('在线客服'),
    welcome: text('welcome').notNull().default('您好，我是 Atlas 在线客服，请问有什么可以帮您？'),
    rateLimitRpm: integer('rate_limit_rpm').notNull().default(20),
    blockedWords: text('blocked_words').array().notNull().default(emptyTextArray),
    updatedBy: uuid('updated_by').references(() => users.id),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    shareKeyUnique: uniqueIndex('guest_support_configs_share_key_unique').on(table.shareKey),
  }),
);

/** WP-29：访客提问日志（仅追加，用于统计与风控审计）。 */
export const guestSupportLogs = pgTable('guest_support_logs', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  shareKey: text('share_key').notNull(),
  visitorId: text('visitor_id'),
  ip: text('ip'),
  question: text('question').notNull(),
  answer: text('answer'),
  citationsJson: jsonb('citations_json').$type<unknown[]>().notNull().default(emptyJsonArray),
  blocked: boolean('blocked').notNull().default(false),
  blockReason: text('block_reason'),
  hitCount: integer('hit_count').notNull().default(0),
  createdAt: createdAtColumn(),
});