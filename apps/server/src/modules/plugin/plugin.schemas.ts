import { z } from 'zod';

const uuid = z.string().uuid();
const qty = z.union([z.string().trim().min(1), z.number()]);
const source = {
  sourceObjectCode: z.string().trim().max(64).optional(),
  sourceRecordId: uuid.optional(),
  note: z.string().trim().max(500).optional(),
};

export const pluginMoveSchema = z
  .object({
    warehouseId: uuid,
    materialId: uuid,
    qty,
    ...source,
  })
  .strict();

export const pluginStocktakeSchema = z
  .object({
    warehouseId: uuid,
    materialId: uuid,
    countedQty: qty,
    ...source,
  })
  .strict();

export const inventoryQuerySchema = z
  .object({
    warehouseId: uuid.optional(),
    materialId: uuid.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strict();

export const pluginSettingsSchema = z
  .object({
    allowNegativeStock: z.boolean().optional(),
  })
  .strict();

export type PluginMoveInput = z.infer<typeof pluginMoveSchema>;
export type PluginStocktakeInput = z.infer<typeof pluginStocktakeSchema>;
export type InventoryQueryInput = z.infer<typeof inventoryQuerySchema>;
