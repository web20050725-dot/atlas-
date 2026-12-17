import {
  boolean,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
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

/** 库存余额：同一租户/仓库/物料/SKU/质量状态唯一，出入库时在事务内行锁更新。 */
export const invBalances = pgTable(
  'inv_balances',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    warehouseId: uuid('warehouse_id').notNull(),
    materialId: uuid('material_id').notNull(),
    skuId: uuid('sku_id'),
    quality: text('quality').notNull().default('good'),
    qty: numeric('qty', { precision: 18, scale: 4 }).notNull().default('0'),
    lockedQty: numeric('locked_qty', { precision: 18, scale: 4 }).notNull().default('0'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    warehouseIndex: index('ix_inv_balances_tenant_warehouse').on(
      table.tenantId,
      table.warehouseId,
      table.updatedAt,
    ),
  }),
);

/** 库存流水：只追加，记录每次变动后的余额、SKU/质量维度与幂等键。 */
export const invLedger = pgTable(
  'inv_ledger',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    warehouseId: uuid('warehouse_id').notNull(),
    materialId: uuid('material_id').notNull(),
    skuId: uuid('sku_id'),
    quality: text('quality').notNull().default('good'),
    direction: text('direction').notNull(),
    qty: numeric('qty', { precision: 18, scale: 4 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 18, scale: 4 }).notNull(),
    sourceObjectCode: text('source_object_code'),
    sourceRecordId: uuid('source_record_id'),
    operatorUserId: uuid('operator_user_id'),
    note: text('note'),
    idempotencyKey: text('idempotency_key'),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    idempotencyUnique: uniqueIndex('inv_ledger_tenant_idempotency_unique').on(
      table.tenantId,
      table.idempotencyKey,
    ),
    scopeIndex: index('ix_inv_ledger_scope').on(
      table.tenantId,
      table.warehouseId,
      table.materialId,
      table.skuId,
      table.quality,
      table.createdAt,
    ),
  }),
);

/** 安全库存上下限配置：可按仓库/SKU/质量状态限定范围，并记录最近一次预警状态用于去重。 */
export const invStockLimits = pgTable(
  'inv_stock_limits',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    warehouseId: uuid('warehouse_id'),
    materialId: uuid('material_id').notNull(),
    skuId: uuid('sku_id'),
    quality: text('quality').notNull().default('good'),
    minQty: numeric('min_qty', { precision: 18, scale: 4 }),
    maxQty: numeric('max_qty', { precision: 18, scale: 4 }),
    enabled: boolean('enabled').notNull().default(true),
    lastAlertType: text('last_alert_type'),
    lastAlertAt: timestamp('last_alert_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    scopeIndex: index('ix_inv_stock_limits_scope').on(
      table.tenantId,
      table.materialId,
      table.quality,
    ),
  }),
);

