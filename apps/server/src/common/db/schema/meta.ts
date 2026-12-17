import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  createdAtColumn,
  emptyJsonArray,
  emptyJsonObject,
  emptyUuidArray,
  idColumn,
  updatedAtColumn,
} from './shared';
import { tenants } from './system';
import { users } from './auth';
import { orgUnits } from './org';

export const objectDefs = pgTable(
  'object_defs',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    groupName: text('group_name').notNull().default('默认分组'),
    icon: text('icon'),
    description: text('description'),
    isPlugin: boolean('is_plugin').notNull().default(false),
    pluginCode: text('plugin_code'),
    schemaJson: jsonb('schema_json').$type<Record<string, unknown>>().notNull(),
    flowCode: text('flow_code'),
    version: integer('version').notNull().default(1),
    status: text('status').notNull().default('active'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('object_defs_tenant_code_unique').on(table.tenantId, table.code),
  }),
);

export const objectViews = pgTable(
  'object_views',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    objectCode: text('object_code').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    isPublic: boolean('is_public').notNull().default(true),
    ownerUserId: uuid('owner_user_id').references(() => users.id),
    configJson: jsonb('config_json').$type<Record<string, unknown>>().notNull(),
    sort: integer('sort').notNull().default(0),
  },
  (table) => ({
    objectCodeUnique: uniqueIndex('object_views_tenant_object_code_unique').on(
      table.tenantId,
      table.objectCode,
      table.code,
    ),
  }),
);

export const serialCounters = pgTable(
  'serial_counters',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    objectCode: text('object_code').notNull(),
    bucketKey: text('bucket_key').notNull(),
    currentValue: bigint('current_value', { mode: 'number' }).notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.tenantId, table.objectCode, table.bucketKey] }),
  }),
);

export const records = pgTable('records', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  objectCode: text('object_code').notNull(),
  serialNo: text('serial_no'),
  title: text('title'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default(emptyJsonObject),
  status: text('status').notNull().default('draft'),
  flowStatus: text('flow_status').notNull().default('none'),
  flowInstanceId: uuid('flow_instance_id'),
  ownerUserId: uuid('owner_user_id')
    .notNull()
    .references(() => users.id),
  ownerOrgId: uuid('owner_org_id').references(() => orgUnits.id),
  schemaVersion: integer('schema_version').notNull().default(1),
  version: integer('version').notNull().default(1),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  updatedBy: uuid('updated_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export const recordLines = pgTable('record_lines', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  recordId: uuid('record_id')
    .notNull()
    .references(() => records.id, { onDelete: 'cascade' }),
  subtableCode: text('subtable_code').notNull(),
  seq: integer('seq').notNull(),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default(emptyJsonObject),
});

export const recordComments = pgTable('record_comments', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  recordId: uuid('record_id')
    .notNull()
    .references(() => records.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  content: text('content').notNull(),
  mentionIds: uuid('mention_ids').array().notNull().default(emptyUuidArray),
  attachments: jsonb('attachments').$type<unknown[]>().notNull().default(emptyJsonArray),
  createdAt: createdAtColumn(),
});

export const recordHistories = pgTable('record_histories', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  recordId: uuid('record_id')
    .notNull()
    .references(() => records.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id').notNull(),
  action: text('action').notNull(),
  diffJson: jsonb('diff_json').$type<Record<string, unknown>>().notNull(),
  createdAt: createdAtColumn(),
});

export const publicForms = pgTable(
  'public_forms',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    objectCode: text('object_code').notNull(),
    shareKey: text('share_key').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    fieldsJson: jsonb('fields_json').$type<string[]>().notNull().default(emptyJsonArray),
    configJson: jsonb('config_json').$type<Record<string, unknown>>().notNull().default(emptyJsonObject),
    passwordHash: text('password_hash'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    maxSubmissions: integer('max_submissions'),
    submittedCount: integer('submitted_count').notNull().default(0),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('public_forms_tenant_code_unique').on(table.tenantId, table.code),
    shareKeyUnique: uniqueIndex('public_forms_share_key_unique').on(table.shareKey),
  }),
);

// 记录列表、GIN、唯一编号等索引统一在 0000_initial.sql 中维护。
