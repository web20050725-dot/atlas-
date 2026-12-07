import { integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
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
