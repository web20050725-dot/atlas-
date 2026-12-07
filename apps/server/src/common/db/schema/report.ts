import {
  bigint,
  boolean,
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
  emptyUuidArray,
  idColumn,
  updatedAtColumn,
} from './shared';
import { tenants } from './system';
import { users } from './auth';

export const dashboards = pgTable(
  'dashboards',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    isScreen: boolean('is_screen').notNull().default(false),
    roleIds: uuid('role_ids').array().notNull().default(emptyUuidArray),
    layoutJson: jsonb('layout_json').$type<Record<string, unknown>>().notNull(),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('dashboards_tenant_code_unique').on(table.tenantId, table.code),
  }),
);

export const installedTemplates = pgTable(
  'installed_templates',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    templateCode: text('template_code').notNull(),
    version: text('version').notNull(),
    manifestJson: jsonb('manifest_json').$type<Record<string, unknown>>().notNull(),
    installedBy: uuid('installed_by')
      .notNull()
      .references(() => users.id),
    installedAt: timestamp('installed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantTemplateUnique: uniqueIndex('installed_templates_tenant_template_unique').on(
      table.tenantId,
      table.templateCode,
    ),
  }),
);

export const files = pgTable('files', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  bucket: text('bucket').notNull(),
  objectKey: text('object_key').notNull(),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  sha256: text('sha256').notNull(),
  uploadedBy: uuid('uploaded_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAtColumn(),
});

export const auditLogs = pgTable('audit_logs', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
  userId: uuid('user_id'),
  channel: text('channel'),
  action: text('action').notNull(),
  targetType: text('target_type'),
  targetId: text('target_id'),
  detailJson: jsonb('detail_json')
    .$type<Record<string, unknown>>()
    .notNull()
    .default(emptyJsonObject),
  result: text('result').notNull(),
  ip: text('ip'),
  traceId: text('trace_id'),
});
