import {
  bigint,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './shared';

export const tenants = pgTable('tenants', {
  id: idColumn(),
  name: text('name').notNull(),
  code: text('code').notNull().unique(),
  timezone: text('timezone').notNull().default('Asia/Shanghai'),
  configVersion: integer('config_version').notNull().default(1),
  status: text('status').notNull().default('active'),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

export const systemSettings = pgTable(
  'system_settings',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    category: text('category').notNull(),
    key: text('key').notNull(),
    valueJson: jsonb('value_json').$type<unknown>(),
    valueEncrypted: text('value_encrypted'),
    updatedBy: uuid('updated_by'),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantCategoryKeyUnique: uniqueIndex('system_settings_tenant_category_key_unique').on(
      table.tenantId,
      table.category,
      table.key,
    ),
  }),
);

export const licenses = pgTable('licenses', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  licenseKey: text('license_key').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  signature: text('signature').notNull(),
  installedAt: timestamp('installed_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * 备份归档索引。实际归档文件在宿主备份目录，数据库只保存可审计元数据，
 * 不把 pg_dump、MinIO 对象或密钥写进业务表。
 */
export const backupRecords = pgTable('backup_records', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  filename: text('filename').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  sha256: text('sha256').notNull(),
  status: text('status').notNull().default('completed'),
  errorMessage: text('error_message'),
  createdBy: uuid('created_by'),
  createdAt: createdAtColumn(),
});

/**
 * 在线升级任务。真正执行升级的是宿主机 atlas-upgrader，
 * Atlas 只持久化受控任务状态，绝不挂载 docker.sock。
 */
export const upgradeJobs = pgTable('upgrade_jobs', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  uploadId: text('upload_id').notNull(),
  packagePath: text('package_path').notNull(),
  version: text('version'),
  status: text('status').notNull().default('queued'),
  stage: text('stage').notNull().default('queued'),
  message: text('message'),
  createdBy: uuid('created_by'),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});
