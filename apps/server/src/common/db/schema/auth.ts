import { sql } from 'drizzle-orm';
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
import {
  createdAtColumn,
  emptyJsonObject,
  emptyTextArray,
  emptyUuidArray,
  idColumn,
  updatedAtColumn,
} from './shared';
import { tenants } from './system';

export const users = pgTable(
  'users',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    username: text('username').notNull(),
    name: text('name').notNull(),
    phone: text('phone'),
    email: text('email'),
    avatarFileId: uuid('avatar_file_id'),
    employeeNo: text('employee_no'),
    passwordHash: text('password_hash').notNull(),
    mustChangePassword: boolean('must_change_password').notNull().default(true),
    isSuperAdmin: boolean('is_super_admin').notNull().default(false),
    isServiceAccount: boolean('is_service_account').notNull().default(false),
    status: text('status').notNull().default('active'),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantUsernameUnique: uniqueIndex('users_tenant_username_unique').on(
      table.tenantId,
      table.username,
    ),
    phoneActiveUnique: uniqueIndex('ux_users_phone_active')
      .on(table.tenantId, table.phone)
      .where(sql`phone IS NOT NULL AND status <> 'deleted'`),
  }),
);

export const userSessions = pgTable('user_sessions', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  tokenHash: text('token_hash').notNull().unique(),
  clientType: text('client_type').notNull(),
  deviceInfo: text('device_info'),
  ip: text('ip'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  lastActiveAt: timestamp('last_active_at', { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: createdAtColumn(),
});

export const userIdentities = pgTable(
  'user_identities',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    channelType: text('channel_type').notNull(),
    externalId: text('external_id').notNull(),
    accountId: text('account_id').notNull().default(''),
    displayName: text('display_name'),
    credentialsEnc: text('credentials_enc'),
    extra: jsonb('extra').$type<Record<string, unknown>>().notNull().default(emptyJsonObject),
    status: text('status').notNull().default('active'),
    boundAt: timestamp('bound_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => ({
    externalActiveUnique: uniqueIndex('ux_identities_ext_active')
      .on(table.tenantId, table.channelType, table.accountId, table.externalId)
      .where(sql`status = 'active'`),
    userChannelActiveUnique: uniqueIndex('ux_identities_user_channel_active')
      .on(table.tenantId, table.userId, table.channelType)
      .where(sql`status = 'active' AND channel_type = 'wechat_clawbot'`),
  }),
);

export const inviteTokens = pgTable('invite_tokens', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  token: text('token').notNull().unique(),
  orgUnitId: uuid('org_unit_id'),
  positionId: uuid('position_id'),
  roleIds: uuid('role_ids').array().notNull().default(emptyUuidArray),
  maxUses: integer('max_uses'),
  usedCount: integer('used_count').notNull().default(0),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAtColumn(),
});

export const openApiKeys = pgTable('open_api_keys', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  keyId: text('key_id').notNull().unique(),
  name: text('name').notNull(),
  secretEnc: text('secret_enc').notNull(),
  serviceUserId: uuid('service_user_id')
    .notNull()
    .references(() => users.id),
  allowedScopes: text('allowed_scopes').array().notNull().default(emptyTextArray),
  ipWhitelist: text('ip_whitelist').array().notNull().default(emptyTextArray),
  rateLimitRpm: integer('rate_limit_rpm').notNull().default(300),
  status: text('status').notNull().default('active'),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAtColumn(),
});
