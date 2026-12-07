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
import { createdAtColumn, idColumn } from './shared';
import { tenants } from './system';
import { users } from './auth';

export const configChangesets = pgTable('config_changesets', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  title: text('title').notNull(),
  reason: text('reason'),
  opsJson: jsonb('ops_json').$type<unknown[]>().notNull(),
  inverseOps: jsonb('inverse_ops').$type<unknown[]>(),
  baseVersion: integer('base_version').notNull(),
  targetVersion: integer('target_version'),
  source: text('source').notNull(),
  status: text('status').notNull(),
  isHighRisk: boolean('is_high_risk').notNull().default(false),
  validationJson: jsonb('validation_json').$type<unknown>(),
  impactJson: jsonb('impact_json').$type<unknown>(),
  metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
  conversationId: uuid('conversation_id'),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAtColumn(),
  appliedBy: uuid('applied_by').references(() => users.id),
  appliedAt: timestamp('applied_at', { withTimezone: true }),
});

export const configVersions = pgTable(
  'config_versions',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    version: integer('version').notNull(),
    changesetId: uuid('changeset_id')
      .notNull()
      .references(() => configChangesets.id),
    summary: text('summary').notNull(),
    snapshotS3Key: text('snapshot_s3_key'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    tenantVersionUnique: uniqueIndex('config_versions_tenant_version_unique').on(
      table.tenantId,
      table.version,
    ),
  }),
);
