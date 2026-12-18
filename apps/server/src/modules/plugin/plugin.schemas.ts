import { z } from 'zod';

const uuid = z.string().uuid();
const nullableUuid = uuid.nullable().optional();
const qty = z.union([z.string().trim().min(1), z.number()]);
const nullableQty = qty.nullable().optional();
const quality = z.enum(['good', 'defect']);
const source = {
  sourceObjectCode: z.string().trim().max(64).optional(),
  sourceRecordId: uuid.optional(),
  note: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
};

export const pluginMoveSchema = z
  .object({
    warehouseId: uuid,
    materialId: uuid,
    skuId: uuid.optional(),
    quality: quality.optional(),
    qty,
    ...source,
  })
  .strict();

export const pluginStocktakeSchema = z
  .object({
    warehouseId: uuid,
    materialId: uuid,
    skuId: uuid.optional(),
    quality: quality.optional(),
    countedQty: qty,
    ...source,
  })
  .strict();

export const pluginTransferSchema = z
  .object({
    fromWarehouseId: uuid,
    toWarehouseId: uuid,
    materialId: uuid,
    skuId: uuid.optional(),
    quality: quality.optional(),
    qty,
    ...source,
  })
  .strict();

export const pluginConvertSchema = z
  .object({
    warehouseId: uuid,
    materialId: uuid,
    skuId: uuid.optional(),
    fromQuality: quality.optional(),
    toQuality: quality.optional(),
    qty,
    ...source,
  })
  .strict();

export const stockLimitUpsertSchema = z
  .object({
    warehouseId: nullableUuid,
    materialId: uuid,
    skuId: nullableUuid,
    quality: quality.optional(),
    minQty: nullableQty,
    maxQty: nullableQty,
    enabled: z.boolean().optional(),
  })
  .strict();

export const inventoryQuerySchema = z
  .object({
    warehouseId: uuid.optional(),
    materialId: uuid.optional(),
    skuId: uuid.optional(),
    quality: quality.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strict();

export const pluginSettingsSchema = z
  .object({
    allowNegativeStock: z.boolean().optional(),
    recycleDays: z.number().int().min(1).max(3650).optional(),
    maxHold: z.number().int().min(1).max(1000).optional(),
    autoRecycleEnabled: z.boolean().optional(),
    followupReminderEnabled: z.boolean().optional(),
    defaultGeofenceRadiusM: z.number().int().min(20).max(5000).optional(),
    defaultLateToleranceMinutes: z.number().int().min(0).max(120).optional(),
    defaultEarlyToleranceMinutes: z.number().int().min(0).max(120).optional(),
    allowOutsideAsFieldDefault: z.boolean().optional(),
    performanceDistributionEnabled: z.boolean().optional(),
  })
  .strict();

export type PluginMoveInput = z.infer<typeof pluginMoveSchema>;
export type PluginStocktakeInput = z.infer<typeof pluginStocktakeSchema>;
export type PluginTransferInput = z.infer<typeof pluginTransferSchema>;
export type PluginConvertInput = z.infer<typeof pluginConvertSchema>;
export type StockLimitUpsertInput = z.infer<typeof stockLimitUpsertSchema>;
export type InventoryQueryInput = z.infer<typeof inventoryQuerySchema>;