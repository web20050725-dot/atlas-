import { index, jsonb, numeric, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, emptyJsonObject, idColumn } from './shared';
import { tenants } from './system';
import { users } from './auth';

/** 假期余额只追加流水账本：应用层仅插入，数据库触发器拒绝更新与删除。 */
export const hrLeaveLedger = pgTable(
  'hr_leave_ledger',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    balanceId: uuid('balance_id').notNull(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => users.id),
    leaveTypeId: uuid('leave_type_id').notNull(),
    requestId: uuid('request_id'),
    entryType: text('entry_type').notNull(),
    changeDays: numeric('change_days', { precision: 10, scale: 2 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 10, scale: 2 }).notNull(),
    reason: text('reason'),
    actorId: uuid('actor_id').references(() => users.id),
    detailJson: jsonb('detail_json').$type<Record<string, unknown>>().notNull().default(emptyJsonObject),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    balanceIndex: index('ix_hr_leave_ledger_balance').on(
      table.tenantId,
      table.balanceId,
      table.createdAt,
    ),
    employeeIndex: index('ix_hr_leave_ledger_employee').on(
      table.tenantId,
      table.employeeId,
      table.createdAt,
    ),
    requestUnique: uniqueIndex('ux_hr_leave_ledger_request').on(
      table.tenantId,
      table.requestId,
      table.entryType,
    ),
  }),
);