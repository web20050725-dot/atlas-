import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, emptyJsonObject, idColumn } from './shared';
import { tenants } from './system';
import { users } from './auth';

/** CRM 公海池流转日志：领取/释放/自动回收/线索转化。 */
export const crmPoolLogs = pgTable(
  'crm_pool_logs',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    recordId: uuid('record_id').notNull(),
    action: text('action').notNull(),
    fromUserId: uuid('from_user_id').references(() => users.id),
    toUserId: uuid('to_user_id').references(() => users.id),
    actorId: uuid('actor_id').references(() => users.id),
    reason: text('reason'),
    detailJson: jsonb('detail_json').$type<Record<string, unknown>>().notNull().default(emptyJsonObject),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    tenantCreatedIndex: index('ix_crm_pool_logs_tenant_created').on(table.tenantId, table.createdAt),
    recordIndex: index('ix_crm_pool_logs_record').on(table.tenantId, table.recordId, table.createdAt),
  }),
);

/** 线索转化幂等台账：一条线索只能成功转化一次。 */
export const crmLeadConversions = pgTable(
  'crm_lead_conversions',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    leadId: uuid('lead_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    contactId: uuid('contact_id'),
    opportunityId: uuid('opportunity_id'),
    convertedBy: uuid('converted_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    leadUnique: uniqueIndex('ux_crm_lead_conversions_lead').on(table.tenantId, table.leadId),
  }),
);

/** 跟进提醒去重台账：同一跟进记录只提醒一次。 */
export const crmFollowupReminders = pgTable(
  'crm_followup_reminders',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    followupId: uuid('followup_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    remindAt: timestamp('remind_at', { withTimezone: true }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    followupUnique: uniqueIndex('ux_crm_followup_reminders_followup').on(
      table.tenantId,
      table.followupId,
    ),
    dueIndex: index('ix_crm_followup_reminders_due').on(table.tenantId, table.remindAt),
  }),
);