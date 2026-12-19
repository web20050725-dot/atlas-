import { http } from '@/lib/http';

export type InventoryQuality = 'good' | 'defect';

export interface InventoryBalance {
  id: string;
  warehouseId: string;
  warehouseName?: string | null;
  materialId: string;
  materialName?: string | null;
  skuId: string | null;
  skuName?: string | null;
  quality: InventoryQuality;
  qty: string;
  lockedQty: string;
  updatedAt: string;
}

export interface InventoryLedgerRow {
  id: string;
  warehouseId: string;
  warehouseName?: string | null;
  materialId: string;
  materialName?: string | null;
  skuId: string | null;
  skuName?: string | null;
  quality: InventoryQuality;
  direction: string;
  qty: string;
  balanceAfter: string;
  sourceObjectCode: string | null;
  sourceRecordId: string | null;
  note: string | null;
  createdAt: string;
}

export interface InventoryStockLimit {
  id: string;
  warehouseId: string | null;
  warehouseName?: string | null;
  materialId: string;
  materialName?: string | null;
  skuId: string | null;
  skuName?: string | null;
  quality: InventoryQuality;
  minQty: string | null;
  maxQty: string | null;
  enabled: boolean;
  lastAlertType: string | null;
  lastAlertAt: string | null;
  currentQty: string;
  status: 'low' | 'high' | 'normal';
  updatedAt: string;
}

export interface InventoryStockAlert {
  limitId: string;
  warehouseId: string | null;
  warehouseName?: string | null;
  materialId: string;
  materialName?: string | null;
  skuId: string | null;
  skuName?: string | null;
  quality: InventoryQuality;
  minQty: string | null;
  maxQty: string | null;
  currentQty: string;
  alertType: 'low' | 'high';
  notified: boolean;
  lastAlertAt: string | null;
  updatedAt: string;
}

export interface InventoryMovePayload {
  warehouseId: string;
  materialId: string;
  skuId?: string;
  quality?: InventoryQuality;
  qty: string;
  note?: string;
}

export interface InventoryStocktakePayload {
  warehouseId: string;
  materialId: string;
  skuId?: string;
  quality?: InventoryQuality;
  countedQty: string;
  note?: string;
}

export interface InventoryTransferPayload {
  fromWarehouseId: string;
  toWarehouseId: string;
  materialId: string;
  skuId?: string;
  quality?: InventoryQuality;
  qty: string;
  note?: string;
}

export interface InventoryConvertPayload {
  warehouseId: string;
  materialId: string;
  skuId?: string;
  fromQuality: InventoryQuality;
  toQuality: InventoryQuality;
  qty: string;
  note?: string;
}

export interface StockLimitPayload {
  warehouseId?: string | null;
  materialId: string;
  skuId?: string | null;
  quality?: InventoryQuality;
  minQty?: string | null;
  maxQty?: string | null;
  enabled?: boolean;
}

export const inventoryApi = {
  balances: (params?: { warehouseId?: string; materialId?: string; limit?: number }) =>
    http.get<InventoryBalance[]>('/plugins/plugin_inventory/balances', { params }),
  ledger: (params?: { warehouseId?: string; materialId?: string; limit?: number }) =>
    http.get<InventoryLedgerRow[]>('/plugins/plugin_inventory/ledger', { params }),
  inbound: (payload: InventoryMovePayload) =>
    http.post('/plugins/plugin_inventory/inbound', payload),
  outbound: (payload: InventoryMovePayload) =>
    http.post('/plugins/plugin_inventory/outbound', payload),
  stocktake: (payload: InventoryStocktakePayload) =>
    http.post('/plugins/plugin_inventory/stocktake', payload),
  transfer: (payload: InventoryTransferPayload) =>
    http.post('/plugins/plugin_inventory/transfer', payload),
  convert: (payload: InventoryConvertPayload) =>
    http.post('/plugins/plugin_inventory/convert', payload),
  stockLimits: () => http.get<InventoryStockLimit[]>('/plugins/plugin_inventory/stock-limits'),
  upsertStockLimit: (payload: StockLimitPayload) =>
    http.put<InventoryStockLimit>('/plugins/plugin_inventory/stock-limits', payload),
  deleteStockLimit: (id: string) =>
    http.delete(`/plugins/plugin_inventory/stock-limits/${id}`),
  stockAlerts: () =>
    http.get<InventoryStockAlert[]>('/plugins/plugin_inventory/stock-alerts'),
};