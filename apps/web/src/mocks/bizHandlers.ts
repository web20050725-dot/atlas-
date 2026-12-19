import { delay, http, HttpResponse } from 'msw';
import { mockMeta } from './data';
import type {
  CrmDuplicateResult,
  CrmPerformance,
  CrmPublicPool,
  CrmRecordView,
  CrmSummary,
} from '@/features/crm/api';
import type {
  InventoryBalance,
  InventoryLedgerRow,
  InventoryStockAlert,
  InventoryStockLimit,
} from '@/features/inventory/api';

function ok<T>(data: T, status = 200) {
  return HttpResponse.json({ data, meta: mockMeta }, { status });
}

const nowIso = () => new Date().toISOString();

/* ---------------- 库存 Mock ---------------- */

export const MOCK_WAREHOUSES = [
  { id: 'wh-main', code: 'WH-01', name: '一号原料主仓' },
  { id: 'wh-prod', code: 'WH-02', name: '成品发货仓' },
  { id: 'wh-qc', code: 'WH-03', name: '待检与不良隔离仓' },
];

export const MOCK_MATERIALS = [
  { id: 'mat-bearing', code: 'MAT-1001', name: '主轴精密轴承 6205' },
  { id: 'mat-seal', code: 'MAT-1008', name: '耐油氟胶密封圈 Φ32' },
  { id: 'mat-motor', code: 'MAT-2003', name: '伺服驱动电机 750W' },
  { id: 'mat-shell', code: 'MAT-3012', name: '压铸铝合金外壳 A2' },
];

export const MOCK_SKUS = [
  { id: 'sku-std', code: 'SKU-STD', name: '标准级 · 原厂包装' },
  { id: 'sku-p4', code: 'SKU-P4', name: 'P4 高精度级' },
  { id: 'sku-oem', code: 'SKU-OEM', name: '客户定制规格' },
];

const mockInvBalances: InventoryBalance[] = [
  {
    id: 'inv-b1',
    warehouseId: 'wh-main',
    warehouseName: '一号原料主仓',
    materialId: 'mat-bearing',
    materialName: '主轴精密轴承 6205',
    skuId: 'sku-p4',
    skuName: 'P4 高精度级',
    quality: 'good',
    qty: '128',
    lockedQty: '12',
    updatedAt: '2026-12-19T09:15:00.000Z',
  },
  {
    id: 'inv-b2',
    warehouseId: 'wh-main',
    warehouseName: '一号原料主仓',
    materialId: 'mat-seal',
    materialName: '耐油氟胶密封圈 Φ32',
    skuId: 'sku-std',
    skuName: '标准级 · 原厂包装',
    quality: 'good',
    qty: '42',
    lockedQty: '0',
    updatedAt: '2026-12-19T08:40:00.000Z',
  },
  {
    id: 'inv-b3',
    warehouseId: 'wh-prod',
    warehouseName: '成品发货仓',
    materialId: 'mat-motor',
    materialName: '伺服驱动电机 750W',
    skuId: 'sku-oem',
    skuName: '客户定制规格',
    quality: 'good',
    qty: '65',
    lockedQty: '10',
    updatedAt: '2026-12-18T17:20:00.000Z',
  },
  {
    id: 'inv-b4',
    warehouseId: 'wh-qc',
    warehouseName: '待检与不良隔离仓',
    materialId: 'mat-shell',
    materialName: '压铸铝合金外壳 A2',
    skuId: 'sku-std',
    skuName: '标准级 · 原厂包装',
    quality: 'defect',
    qty: '18',
    lockedQty: '0',
    updatedAt: '2026-12-18T15:10:00.000Z',
  },
];

const mockInvLedger: InventoryLedgerRow[] = [
  {
    id: 'inv-l1',
    warehouseId: 'wh-main',
    warehouseName: '一号原料主仓',
    materialId: 'mat-bearing',
    materialName: '主轴精密轴承 6205',
    skuId: 'sku-p4',
    skuName: 'P4 高精度级',
    quality: 'good',
    direction: 'in',
    qty: '+50',
    balanceAfter: '128',
    sourceObjectCode: 'purchase_inbound',
    sourceRecordId: 'RK-20261219-001',
    note: '采购收货检验合格入库',
    createdAt: '2026-12-19T09:15:00.000Z',
  },
  {
    id: 'inv-l2',
    warehouseId: 'wh-main',
    warehouseName: '一号原料主仓',
    materialId: 'mat-seal',
    materialName: '耐油氟胶密封圈 Φ32',
    skuId: 'sku-std',
    skuName: '标准级 · 原厂包装',
    quality: 'good',
    direction: 'out',
    qty: '-38',
    balanceAfter: '42',
    sourceObjectCode: 'production_issue',
    sourceRecordId: 'LL-20261219-008',
    note: '一号产线工单领料出库',
    createdAt: '2026-12-19T08:40:00.000Z',
  },
  {
    id: 'inv-l3',
    warehouseId: 'wh-qc',
    warehouseName: '待检与不良隔离仓',
    materialId: 'mat-shell',
    materialName: '压铸铝合金外壳 A2',
    skuId: 'sku-std',
    skuName: '标准级 · 原厂包装',
    quality: 'defect',
    direction: 'convert_in',
    qty: '+6',
    balanceAfter: '18',
    sourceObjectCode: null,
    sourceRecordId: null,
    note: '首检外观划伤转不良品',
    createdAt: '2026-12-18T15:10:00.000Z',
  },
];

const mockInvLimits: InventoryStockLimit[] = [
  {
    id: 'lim-1',
    warehouseId: 'wh-main',
    warehouseName: '一号原料主仓',
    materialId: 'mat-seal',
    materialName: '耐油氟胶密封圈 Φ32',
    skuId: 'sku-std',
    skuName: '标准级 · 原厂包装',
    quality: 'good',
    minQty: '60',
    maxQty: '240',
    enabled: true,
    lastAlertType: 'low',
    lastAlertAt: '2026-12-19T08:41:00.000Z',
    currentQty: '42',
    status: 'low',
    updatedAt: '2026-12-19T08:41:00.000Z',
  },
  {
    id: 'lim-2',
    warehouseId: 'wh-main',
    warehouseName: '一号原料主仓',
    materialId: 'mat-bearing',
    materialName: '主轴精密轴承 6205',
    skuId: 'sku-p4',
    skuName: 'P4 高精度级',
    quality: 'good',
    minQty: '80',
    maxQty: '300',
    enabled: true,
    lastAlertType: null,
    lastAlertAt: null,
    currentQty: '128',
    status: 'normal',
    updatedAt: '2026-12-18T12:00:00.000Z',
  },
];

/* ---------------- CRM Mock ---------------- */

const mockCrmLeads: CrmRecordView[] = [
  {
    id: 'lead-1',
    objectCode: 'crm_lead',
    serialNo: 'XS-202612-001',
    title: '苏州精工自动化产线改造需求',
    status: 'active',
    version: 1,
    data: {
      company_name: '苏州精工智能装备有限公司',
      contact_name: '张伟',
      phone: '13800138001',
      source: 'exhibition',
      intent_level: 'A',
      status: 'following',
    },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-3',
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-18T14:20:00.000Z',
  },
  {
    id: 'lead-2',
    objectCode: 'crm_lead',
    serialNo: 'XS-202612-002',
    title: '宁波精密电机年度采购询价',
    status: 'active',
    version: 1,
    data: {
      company_name: '宁波恒达电机股份有限公司',
      contact_name: '王敏',
      phone: '13911223344',
      source: 'referral',
      intent_level: 'A',
      status: 'new',
    },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-3',
    createdAt: '2026-12-17T09:30:00.000Z',
    updatedAt: '2026-12-17T09:30:00.000Z',
  },
  {
    id: 'lead-3',
    objectCode: 'crm_lead',
    serialNo: 'XS-202612-003',
    title: '常州液压配件年度框架合作',
    status: 'active',
    version: 1,
    data: {
      company_name: '常州华泰液压科技有限公司',
      contact_name: '李明',
      phone: '13666778899',
      source: 'web',
      intent_level: 'B',
      status: 'converted',
    },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-3',
    createdAt: '2026-12-02T11:00:00.000Z',
    updatedAt: '2026-12-10T16:00:00.000Z',
  },
];

const mockCrmCustomers: CrmRecordView[] = [
  {
    id: 'cust-1',
    objectCode: 'crm_customer',
    serialNo: 'KH-2026-001',
    title: '华东精密机械制造有限公司',
    status: 'active',
    version: 1,
    data: { pool_status: 'private', phone: '13900001111', last_follow_at: '2026-12-18T16:00:00.000Z' },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-3',
    createdAt: '2026-08-10T09:00:00.000Z',
    updatedAt: '2026-12-18T16:00:00.000Z',
  },
  {
    id: 'cust-2',
    objectCode: 'crm_customer',
    serialNo: 'KH-2026-002',
    title: '常州华泰液压科技有限公司',
    status: 'active',
    version: 1,
    data: { pool_status: 'private', phone: '13666778899', last_follow_at: '2026-12-16T11:30:00.000Z' },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-3',
    createdAt: '2026-12-10T16:00:00.000Z',
    updatedAt: '2026-12-16T11:30:00.000Z',
  },
  {
    id: 'cust-3',
    objectCode: 'crm_customer',
    serialNo: 'KH-2026-003',
    title: '无锡宏远工业设备有限公司',
    status: 'active',
    version: 1,
    data: {
      pool_status: 'public',
      phone: '13755556666',
      pool_entered_at: '2026-12-10T00:00:00.000Z',
      recycle_reason: '超过 30 天未记录跟进自动回收',
    },
    ownerUserId: null,
    ownerOrgId: null,
    createdAt: '2026-06-20T09:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
];

const mockCrmContracts: CrmRecordView[] = [
  {
    id: 'ct-1',
    objectCode: 'crm_contract',
    serialNo: 'HT-2026-018',
    title: '华东精密 2026 Q4 主轴总成采购合同',
    status: 'effective',
    version: 1,
    data: {
      customer_id: 'cust-1',
      contract_type: 'contract',
      contract_amount: 480000,
      paid_amount: 320000,
      unpaid_amount: 160000,
      payment_status: 'partial',
      contract_status: 'effective',
    },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-3',
    createdAt: '2026-11-05T10:00:00.000Z',
    updatedAt: '2026-12-12T14:00:00.000Z',
  },
  {
    id: 'ct-2',
    objectCode: 'crm_contract',
    serialNo: 'HT-2026-021',
    title: '常州华泰液压密封组件年度供货协议',
    status: 'effective',
    version: 1,
    data: {
      customer_id: 'cust-2',
      contract_type: 'order',
      contract_amount: 220000,
      paid_amount: 220000,
      unpaid_amount: 0,
      payment_status: 'paid',
      contract_status: 'completed',
    },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-3',
    createdAt: '2026-12-11T09:30:00.000Z',
    updatedAt: '2026-12-18T10:20:00.000Z',
  },
];

const mockCrmPayments: CrmRecordView[] = [
  {
    id: 'pay-1',
    objectCode: 'crm_payment',
    serialNo: 'HK-2026-031',
    title: '华东精密首期预付款（65%）',
    status: 'confirmed',
    version: 1,
    data: { customer_id: 'cust-1', contract_id: 'ct-1', amount: 320000, method: 'bank', status: 'confirmed' },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-3',
    createdAt: '2026-11-18T11:00:00.000Z',
    updatedAt: '2026-11-18T11:00:00.000Z',
  },
  {
    id: 'pay-2',
    objectCode: 'crm_payment',
    serialNo: 'HK-2026-035',
    title: '常州华泰全额验收款',
    status: 'confirmed',
    version: 1,
    data: { customer_id: 'cust-2', contract_id: 'ct-2', amount: 220000, method: 'bank', status: 'confirmed' },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-3',
    createdAt: '2026-12-18T10:20:00.000Z',
    updatedAt: '2026-12-18T10:20:00.000Z',
  },
];

const mockCrmInvoices: CrmRecordView[] = [
  {
    id: 'inv-c1',
    objectCode: 'crm_invoice',
    serialNo: 'KP-2026-019',
    title: '华东精密机械制造有限公司',
    status: 'issued',
    version: 1,
    data: {
      invoice_title: '华东精密机械制造有限公司',
      customer_id: 'cust-1',
      contract_id: 'ct-1',
      invoice_amount: 320000,
      invoice_type: 'special',
      status: 'issued',
    },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-3',
    createdAt: '2026-11-20T15:00:00.000Z',
    updatedAt: '2026-11-21T09:00:00.000Z',
  },
];

const mockCrmPoolLogs = [
  {
    id: 'pl-1',
    recordId: 'cust-3',
    action: 'recycle',
    fromUserName: '赵强',
    toUserName: null,
    actorName: '系统规则',
    reason: '超 30 天未跟进自动回收至公海',
    createdAt: '2026-12-10T00:00:00.000Z',
  },
  {
    id: 'pl-2',
    recordId: 'cust-2',
    action: 'convert',
    fromUserName: null,
    toUserName: '演示管理员',
    actorName: '演示管理员',
    reason: '线索转化为正式客户',
    createdAt: '2026-12-10T16:00:00.000Z',
  },
];

const CRM_RECORD_MAP: Record<string, CrmRecordView[]> = {
  crm_lead: mockCrmLeads,
  crm_customer: mockCrmCustomers,
  crm_contract: mockCrmContracts,
  crm_payment: mockCrmPayments,
  crm_invoice: mockCrmInvoices,
};

function findWarehouseName(id: string | null | undefined) {
  return MOCK_WAREHOUSES.find((w) => w.id === id)?.name ?? id ?? '全部仓库';
}
function findMaterialName(id: string | null | undefined) {
  return MOCK_MATERIALS.find((m) => m.id === id)?.name ?? id ?? '—';
}
function findSkuName(id: string | null | undefined) {
  if (!id) return null;
  return MOCK_SKUS.find((s) => s.id === id)?.name ?? id;
}

export const bizHandlers = [
  /* CRM 专用业务对象查询与创建（优先于通用 :objectCode 路由） */
  ...Object.keys(CRM_RECORD_MAP).map((code) =>
    http.post(`/api/v1/records/${code}/query`, async () => {
      await delay(60);
      const items = CRM_RECORD_MAP[code] ?? [];
      return ok({ items, total: items.length, page: 1, pageSize: 100 });
    }),
  ),
  ...Object.keys(CRM_RECORD_MAP).map((code) =>
    http.post(`/api/v1/records/${code}`, async ({ request }) => {
      await delay(90);
      const body = (await request.json()) as { data?: Record<string, unknown> };
      const data = body.data ?? {};
      const title = String(data.title ?? data.name ?? data.invoice_title ?? '新记录');
      const created: CrmRecordView = {
        id: `${code}-${Date.now().toString(36)}`,
        objectCode: code,
        serialNo: `${code.slice(-3).toUpperCase()}-${String(Date.now()).slice(-4)}`,
        title,
        status: 'active',
        version: 1,
        data:
          code === 'crm_contract'
            ? {
                ...data,
                paid_amount: 0,
                unpaid_amount: Number(data.contract_amount ?? 0),
                payment_status: 'unpaid',
                contract_status: 'draft',
              }
            : code === 'crm_lead'
              ? { ...data, status: 'new' }
              : code === 'crm_invoice'
                ? { ...data, status: 'pending' }
                : data,
        ownerUserId: 'u_demo_admin',
        ownerOrgId: 'org-3',
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      CRM_RECORD_MAP[code]?.unshift(created);
      return ok(created, 201);
    }),
  ),

  /* 库存台账接口 */
  http.get('/api/v1/plugins/plugin_inventory/balances', async () => {
    await delay(60);
    return ok(mockInvBalances);
  }),
  http.get('/api/v1/plugins/plugin_inventory/ledger', async () => {
    await delay(60);
    return ok(mockInvLedger);
  }),
  http.get('/api/v1/plugins/plugin_inventory/stock-limits', async () => {
    await delay(60);
    return ok(mockInvLimits);
  }),
  http.get('/api/v1/plugins/plugin_inventory/stock-alerts', async () => {
    await delay(60);
    const alerts: InventoryStockAlert[] = mockInvLimits
      .filter((l) => l.enabled && (l.status === 'low' || l.status === 'high'))
      .map((l) => ({
        limitId: l.id,
        warehouseId: l.warehouseId,
        warehouseName: l.warehouseName,
        materialId: l.materialId,
        materialName: l.materialName,
        skuId: l.skuId,
        skuName: l.skuName,
        quality: l.quality,
        minQty: l.minQty,
        maxQty: l.maxQty,
        currentQty: l.currentQty,
        alertType: l.status === 'high' ? 'high' : 'low',
        notified: true,
        lastAlertAt: l.lastAlertAt,
        updatedAt: l.updatedAt,
      }));
    return ok(alerts);
  }),
  http.post('/api/v1/plugins/plugin_inventory/inbound', async ({ request }) => {
    await delay(80);
    const body = (await request.json()) as {
      warehouseId: string;
      materialId: string;
      skuId?: string;
      quality?: 'good' | 'defect';
      qty: string;
      note?: string;
    };
    const delta = Number(body.qty) || 0;
    const found = mockInvBalances.find(
      (b) => b.warehouseId === body.warehouseId && b.materialId === body.materialId,
    );
    const nextQty = found ? Number(found.qty) + delta : delta;
    if (found) {
      found.qty = String(nextQty);
      found.updatedAt = nowIso();
    }
    mockInvLedger.unshift({
      id: `inv-l-${Date.now().toString(36)}`,
      warehouseId: body.warehouseId,
      warehouseName: findWarehouseName(body.warehouseId),
      materialId: body.materialId,
      materialName: findMaterialName(body.materialId),
      skuId: body.skuId ?? null,
      skuName: findSkuName(body.skuId),
      quality: body.quality ?? 'good',
      direction: 'in',
      qty: `+${delta}`,
      balanceAfter: String(nextQty),
      sourceObjectCode: null,
      sourceRecordId: null,
      note: body.note ?? '手工入库',
      createdAt: nowIso(),
    });
    return ok({ ok: true });
  }),
  http.post('/api/v1/plugins/plugin_inventory/outbound', async ({ request }) => {
    await delay(80);
    const body = (await request.json()) as {
      warehouseId: string;
      materialId: string;
      skuId?: string;
      quality?: 'good' | 'defect';
      qty: string;
      note?: string;
    };
    const delta = Number(body.qty) || 0;
    const found = mockInvBalances.find(
      (b) => b.warehouseId === body.warehouseId && b.materialId === body.materialId,
    );
    const nextQty = Math.max(0, (found ? Number(found.qty) : 0) - delta);
    if (found) {
      found.qty = String(nextQty);
      found.updatedAt = nowIso();
    }
    mockInvLedger.unshift({
      id: `inv-l-${Date.now().toString(36)}`,
      warehouseId: body.warehouseId,
      warehouseName: findWarehouseName(body.warehouseId),
      materialId: body.materialId,
      materialName: findMaterialName(body.materialId),
      skuId: body.skuId ?? null,
      skuName: findSkuName(body.skuId),
      quality: body.quality ?? 'good',
      direction: 'out',
      qty: `-${delta}`,
      balanceAfter: String(nextQty),
      sourceObjectCode: null,
      sourceRecordId: null,
      note: body.note ?? '手工出库',
      createdAt: nowIso(),
    });
    return ok({ ok: true });
  }),
  http.post('/api/v1/plugins/plugin_inventory/stocktake', async () => {
    await delay(80);
    return ok({ ok: true });
  }),
  http.post('/api/v1/plugins/plugin_inventory/transfer', async () => {
    await delay(80);
    return ok({ ok: true });
  }),
  http.post('/api/v1/plugins/plugin_inventory/convert', async () => {
    await delay(80);
    return ok({ ok: true });
  }),
  http.put('/api/v1/plugins/plugin_inventory/stock-limits', async ({ request }) => {
    await delay(80);
    const body = (await request.json()) as Partial<InventoryStockLimit>;
    const created: InventoryStockLimit = {
      id: `lim-${Date.now().toString(36)}`,
      warehouseId: body.warehouseId ?? null,
      warehouseName: body.warehouseId ? findWarehouseName(body.warehouseId) : null,
      materialId: body.materialId ?? 'mat-bearing',
      materialName: findMaterialName(body.materialId),
      skuId: body.skuId ?? null,
      skuName: findSkuName(body.skuId),
      quality: body.quality ?? 'good',
      minQty: body.minQty ?? null,
      maxQty: body.maxQty ?? null,
      enabled: body.enabled ?? true,
      lastAlertType: null,
      lastAlertAt: null,
      currentQty: '100',
      status: 'normal',
      updatedAt: nowIso(),
    };
    mockInvLimits.unshift(created);
    return ok(created);
  }),
  http.delete('/api/v1/plugins/plugin_inventory/stock-limits/:id', async ({ params }) => {
    await delay(60);
    const idx = mockInvLimits.findIndex((item) => item.id === params.id);
    if (idx >= 0) mockInvLimits.splice(idx, 1);
    return ok({ ok: true });
  }),

  /* CRM 插件接口 */
  http.get('/api/v1/plugins/plugin_crm/summary', async () => {
    await delay(60);
    const publicItems = mockCrmCustomers.filter((c) => c.data.pool_status === 'public');
    const privateItems = mockCrmCustomers.filter((c) => c.data.pool_status !== 'public');
    const summary: CrmSummary = {
      enabled: true,
      counts: {
        crm_lead: mockCrmLeads.length,
        crm_customer: mockCrmCustomers.length,
        crm_contract: mockCrmContracts.length,
      },
      pool: { public: publicItems.length, private: privateItems.length },
      holdings: privateItems.length,
      maxHold: 30,
      settings: {
        recycleDays: 30,
        maxHold: 30,
        autoRecycleEnabled: true,
        followupReminderEnabled: true,
      },
      recentLogs: mockCrmPoolLogs,
    };
    return ok(summary);
  }),

  http.get('/api/v1/plugins/plugin_crm/public-pool', async () => {
    await delay(60);
    const items = mockCrmCustomers
      .filter((c) => c.data.pool_status === 'public')
      .map((c) => ({ id: c.id, title: c.title, serialNo: c.serialNo, data: c.data, version: c.version, updatedAt: c.updatedAt }));
    const pool: CrmPublicPool = {
      items,
      holdings: mockCrmCustomers.length - items.length,
      maxHold: 30,
      recycleDays: 30,
      recentLogs: mockCrmPoolLogs,
    };
    return ok(pool);
  }),

  http.post('/api/v1/plugins/plugin_crm/duplicates/check', async ({ request }) => {
    await delay(70);
    const body = (await request.json()) as { name?: string; phone?: string; taxNo?: string };
    const matches = [...mockCrmCustomers, ...mockCrmLeads].filter((rec) => {
      if (body.name && rec.title.includes(body.name)) return true;
      if (body.phone && String(rec.data.phone ?? '').includes(body.phone)) return true;
      return false;
    });
    const res: CrmDuplicateResult = {
      count: matches.length,
      duplicates: matches.map((m) => ({
        objectCode: m.objectCode,
        recordId: m.id,
        title: m.title,
        matchedFields: [body.name ? '名称' : '', body.phone ? '手机号' : ''].filter(Boolean),
        phone: String(m.data.phone ?? '') || null,
        poolStatus: String(m.data.pool_status ?? '') || null,
      })),
      checked: { name: body.name ?? null, phone: body.phone ?? null, taxNo: body.taxNo ?? null },
    };
    return ok(res);
  }),

  http.post('/api/v1/plugins/plugin_crm/leads/:id/convert', async ({ params }) => {
    await delay(80);
    const lead = mockCrmLeads.find((l) => l.id === params.id);
    if (lead) lead.data = { ...lead.data, status: 'converted' };
    return ok({
      leadId: String(params.id),
      customerId: 'cust-new',
      contactId: null,
      opportunityId: null,
      duplicate: false,
    });
  }),

  http.post('/api/v1/plugins/plugin_crm/customers/:id/claim', async ({ params }) => {
    await delay(80);
    const cust = mockCrmCustomers.find((c) => c.id === params.id);
    if (cust) cust.data = { ...cust.data, pool_status: 'private', last_follow_at: nowIso() };
    return ok({ customer: cust, holdings: 3, maxHold: 30 });
  }),

  http.post('/api/v1/plugins/plugin_crm/customers/:id/release', async ({ params }) => {
    await delay(80);
    const cust = mockCrmCustomers.find((c) => c.id === params.id);
    if (cust) cust.data = { ...cust.data, pool_status: 'public', pool_entered_at: nowIso(), recycle_reason: '手动释放至公海池' };
    return ok({ customer: cust });
  }),

  http.get('/api/v1/plugins/plugin_crm/performance', async () => {
    await delay(80);
    const perf: CrmPerformance = {
      summary: {
        contractCount: 14,
        contractAmount: 2_680_000,
        paidAmount: 1_960_000,
        unpaidAmount: 720_000,
      },
      funnel: [
        { stage: 'initial', label: '初步接洽', count: 28, amount: 4_200_000 },
        { stage: 'proposal', label: '方案报价', count: 16, amount: 2_950_000 },
        { stage: 'negotiation', label: '商务谈判', count: 9, amount: 1_780_000 },
        { stage: 'won', label: '赢单签约', count: 6, amount: 1_120_000 },
      ],
      deptRanking: [
        { orgId: 'org-3', orgName: '华东销售大区', contractCount: 8, contractAmount: 1_620_000, paidAmount: 1_260_000, unpaidAmount: 360_000, collectionRate: 77.8 },
        { orgId: 'org-4', orgName: '华南大客户部', contractCount: 4, contractAmount: 740_000, paidAmount: 520_000, unpaidAmount: 220_000, collectionRate: 70.3 },
        { orgId: 'org-5', orgName: '华北渠道组', contractCount: 2, contractAmount: 320_000, paidAmount: 180_000, unpaidAmount: 140_000, collectionRate: 56.3 },
      ],
      userRanking: [
        { userId: 'p-4', userName: '陈雪', contractCount: 6, contractAmount: 1_240_000, paidAmount: 980_000, unpaidAmount: 260_000, collectionRate: 79.0 },
        { userId: 'u_demo_admin', userName: '演示管理员', contractCount: 4, contractAmount: 780_000, paidAmount: 580_000, unpaidAmount: 200_000, collectionRate: 74.4 },
        { userId: 'p-5', userName: '赵强', contractCount: 4, contractAmount: 660_000, paidAmount: 400_000, unpaidAmount: 260_000, collectionRate: 60.6 },
      ],
      scope: { unrestricted: true, orgIds: [] },
    };
    return ok(perf);
  }),
];
