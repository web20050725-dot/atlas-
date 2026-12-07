import { sql } from 'drizzle-orm';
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
import { createdAtColumn, idColumn, updatedAtColumn } from './shared';
import { tenants } from './system';
import { users } from './auth';

export const automations = pgTable(
  'automations',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    triggerType: text('trigger_type').notNull(),
    triggerConfig: jsonb('trigger_config').$type<Record<string, unknown>>().notNull(),
    conditionAst: jsonb('condition_ast').$type<unknown>(),
    actionsJson: jsonb('actions_json').$type<unknown[]>().notNull(),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('automations_tenant_code_unique').on(table.tenantId, table.code),
  }),
);

export const automationRuns = pgTable(
  'automation_runs',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    automationId: uuid('automation_id')
      .notNull()
      .references(() => automations.id),
    idempotencyKey: text('idempotency_key').notNull(),
    eventId: uuid('event_id'),
    status: text('status').notNull(),
    inputJson: jsonb('input_json').$type<unknown>(),
    outputJson: jsonb('output_json').$type<unknown>(),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => ({
    idempotencyUnique: uniqueIndex('automation_runs_idempotency_unique').on(
      table.tenantId,
      table.automationId,
      table.idempotencyKey,
    ),
  }),
);

export const domainEvents = pgTable('domain_events', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  eventType: text('event_type').notNull(),
  aggregateType: text('aggregate_type').notNull(),
  aggregateId: uuid('aggregate_id').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  depth: integer('depth').notNull().default(0),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  createdAt: createdAtColumn(),
});

export const notifications = pgTable('notifications', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  category: text('category').notNull(),
  title: text('title').notNull(),
  cardJson: jsonb('card_json').$type<Record<string, unknown>>().notNull(),
  isRead: boolean('is_read').notNull().default(false),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: createdAtColumn(),
});

export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    id: idColumn(),
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    channelType: text('channel_type').notNull(),
    status: text('status').notNull(),
    errorMessage: text('error_message'),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    attemptCount: integer('attempt_count').notNull().default(0),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (table) => ({
    pendingDueIndex: index('ix_notification_deliveries_pending')
      .on(table.nextAttemptAt)
      .where(sql`status = 'pending'`),
  }),
);

export const notificationPreferences = pgTable('notification_preferences', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  channelPriority: text('channel_priority')
    .array()
    .notNull()
    .default(sql`'{wechat_clawbot,wecom,dingtalk,feishu,mp_weixin}'::text[]`),
  dndEnabled: boolean('dnd_enabled').notNull().default(true),
  dndStart: text('dnd_start').notNull().default('22:00'),
  dndEnd: text('dnd_end').notNull().default('07:30'),
  guidePush: boolean('guide_push').notNull().default(true),
  updatedAt: updatedAtColumn(),
});
