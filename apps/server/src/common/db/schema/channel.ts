import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, emptyJsonObject, idColumn, updatedAtColumn } from './shared';
import { tenants } from './system';
import { users } from './auth';

/**
 * 通道账户（租户级）。
 *
 * OpenClaw Gateway 自己保存微信登录凭据；Atlas 只保存加密后的账户引用，
 * 不复制 token / 二维码内容，避免把 OpenClaw 的凭据边界带进 Atlas。
 */
export const channelAccounts = pgTable(
  'channel_accounts',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    channelType: text('channel_type').notNull(),
    accountId: text('account_id').notNull(),
    displayName: text('display_name'),
    status: text('status').notNull().default('active'),
    credentialRefEnc: text('credential_ref_enc'),
    linkedAt: timestamp('linked_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    accountUnique: uniqueIndex('ux_channel_accounts_tenant_channel_account').on(
      table.tenantId,
      table.channelType,
      table.accountId,
    ),
  }),
);

/** 管理员在 OpenClaw Gateway 发起的扫码登录会话；二维码密文只在服务端短暂保存。 */
export const channelLoginSessions = pgTable(
  'channel_login_sessions',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    channelType: text('channel_type').notNull(),
    status: text('status').notNull().default('pending'),
    tokenHash: text('token_hash').notNull(),
    qrEnc: text('qr_enc'),
    gatewaySessionKey: text('gateway_session_key'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tokenUnique: uniqueIndex('ux_channel_login_sessions_token').on(table.tokenHash),
    tenantStatusIndex: index('ix_channel_login_sessions_tenant_status').on(
      table.tenantId,
      table.status,
    ),
  }),
);

/** 员工首次私信时的绑定会话；绑定成功后写入 user_identities。 */
export const channelBindSessions = pgTable(
  'channel_bind_sessions',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    channelType: text('channel_type').notNull(),
    accountId: text('account_id').notNull(),
    externalId: text('external_id').notNull(),
    displayName: text('display_name'),
    tokenHash: text('token_hash').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    verifiedUserId: uuid('verified_user_id').references(() => users.id),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tokenUnique: uniqueIndex('ux_channel_bind_sessions_token').on(table.tokenHash),
    activeExternalUnique: uniqueIndex('ux_channel_bind_sessions_active_external')
      .on(table.tenantId, table.channelType, table.accountId, table.externalId)
      .where(sql`status = 'pending'`),
  }),
);

/** 入站/出站消息幂等记录；外部消息 ID 在租户+账户范围内唯一。 */
export const channelMessages = pgTable(
  'channel_messages',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    channelType: text('channel_type').notNull(),
    accountId: text('account_id').notNull(),
    externalMessageId: text('external_message_id').notNull(),
    direction: text('direction').notNull(),
    userId: uuid('user_id').references(() => users.id),
    payloadJson: jsonb('payload_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    status: text('status').notNull().default('received'),
    errorMessage: text('error_message'),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    messageUnique: uniqueIndex('ux_channel_messages_external').on(
      table.tenantId,
      table.channelType,
      table.accountId,
      table.externalMessageId,
      table.direction,
    ),
    userIndex: index('ix_channel_messages_tenant_user').on(table.tenantId, table.userId),
  }),
);

/**
 * 文本通道的快捷回复动作。
 *
 * 卡片发送时把「回复 1 / 2」写入本表；入站消费使用条件更新保证只执行一次。
 * expires_at 默认 30 分钟，与 docs/11 §2.2 一致。
 */
export const channelPendingActions = pgTable(
  'channel_pending_actions',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    channelType: text('channel_type').notNull(),
    accountId: text('account_id').notNull(),
    externalId: text('external_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    replyCode: text('reply_code').notNull(),
    actionType: text('action_type').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    messageId: text('message_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    lookupIndex: index('ix_channel_pending_actions_lookup').on(
      table.tenantId,
      table.channelType,
      table.accountId,
      table.externalId,
      table.consumedAt,
      table.createdAt,
    ),
  }),
);

/** H5 详情页一次性短链；只保存 token 哈希，5 分钟过期且仅可消费一次。 */
export const channelDeepLinks = pgTable(
  'channel_deep_links',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    tokenUnique: uniqueIndex('ux_channel_deep_links_token').on(table.tokenHash),
  }),
);
