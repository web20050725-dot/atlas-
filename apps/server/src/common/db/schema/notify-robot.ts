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
import { createdAtColumn, emptyJsonArray, emptyJsonObject, idColumn, updatedAtColumn } from './shared';
import { tenants } from './system';
import { users } from './auth';
import { notifications } from './automation';

export const NOTIFY_ROBOT_CHANNEL_TYPES = ['wecom', 'dingtalk', 'webhook'] as const;
export type NotifyRobotChannelType = (typeof NOTIFY_ROBOT_CHANNEL_TYPES)[number];

export interface NotifyRobotAttempt {
  attempt: number;
  at: string;
  status: 'sent' | 'failed';
  httpStatus?: number;
  error?: string;
}

export const notifyRobots = pgTable(
  'notify_robots',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    channelType: text('channel_type').notNull(),
    webhookUrlEnc: text('webhook_url_enc').notNull(),
    secretEnc: text('secret_enc'),
    categoriesJson: jsonb('categories_json').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    enabled: boolean('enabled').notNull().default(true),
    description: text('description'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('ux_notify_robots_tenant_code').on(table.tenantId, table.code),
  }),
);

export const notifyRobotDeliveries = pgTable(
  'notify_robot_deliveries',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    robotId: uuid('robot_id')
      .notNull()
      .references(() => notifyRobots.id, { onDelete: 'cascade' }),
    notificationId: uuid('notification_id').references(() => notifications.id, {
      onDelete: 'set null',
    }),
    category: text('category').notNull(),
    title: text('title').notNull(),
    cardJson: jsonb('card_json').$type<Record<string, unknown>>().notNull().default(emptyJsonObject),
    status: text('status').notNull().default('pending'),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    attemptsJson: jsonb('attempts_json')
      .$type<NotifyRobotAttempt[]>()
      .notNull()
      .default(emptyJsonArray),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    pendingIndex: index('ix_notify_robot_deliveries_pending')
      .on(table.nextAttemptAt)
      .where(sql`status = 'pending'`),
    tenantCreatedIndex: index('ix_notify_robot_deliveries_tenant_created').on(
      table.tenantId,
      table.createdAt,
    ),
  }),
);