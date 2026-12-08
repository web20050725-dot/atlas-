import { jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, emptyJsonObject, idColumn, updatedAtColumn } from './shared';
import { tenants } from './system';

/** 租户已启用插件及插件级运行参数。 */
export const tenantPlugins = pgTable(
  'tenant_plugins',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    version: text('version').notNull(),
    settingsJson: jsonb('settings_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    enabledAt: timestamp('enabled_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('tenant_plugins_tenant_code_unique').on(
      table.tenantId,
      table.code,
    ),
  }),
);

/** 库存余额：同一租户/仓库/物料唯一，出入库时在事务内行锁更新。 */
export const invBalances = pgTable(
  'inv_balances',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    warehouseId: uuid('warehouse_id').notNull(),
    materialId: uuid('material_id').notNull(),
    qty: numeric('qty', { precision: 18, scale: 4 }).notNull().default('0'),
    lockedQty: numeric('locked_qty', { precision: 18, scale: 4 }).notNull().default('0'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantWarehouseMaterialUnique: uniqueIndex('inv_balances_tenant_warehouse_material_unique').on(
      table.tenantId,
      table.warehouseId,
      table.materialId,
    ),
  }),
);

/** 库存流水：只追加，记录每次变动后的余额。 */
export const invLedger = pgTable('inv_ledger', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  warehouseId: uuid('warehouse_id').notNull(),
  materialId: uuid('material_id').notNull(),
  direction: text('direction').notNull(),
  qty: numeric('qty', { precision: 18, scale: 4 }).notNull(),
  balanceAfter: numeric('balance_after', { precision: 18, scale: 4 }).notNull(),
  sourceObjectCode: text('source_object_code'),
  sourceRecordId: uuid('source_record_id'),
  operatorUserId: uuid('operator_user_id'),
  note: text('note'),
  createdAt: createdAtColumn(),
});
