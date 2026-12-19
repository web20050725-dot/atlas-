import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ArrowLeftRight,
  PackagePlus,
  Repeat,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  DataTable,
  FilterBar,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  Select,
  StatusTag,
  Switch,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
  type StatusTone,
} from '@atlas/ui-web';
import {
  inventoryApi,
  type InventoryBalance,
  type InventoryLedgerRow,
  type InventoryQuality,
  type InventoryStockLimit,
  type StockLimitPayload,
} from '@/features/inventory/api';

const QUALITY_MAP: Record<InventoryQuality, { label: string; tone: StatusTone }> = {
  good: { label: '良品', tone: 'success' },
  defect: { label: '不良品', tone: 'danger' },
};

const DIRECTION_MAP: Record<string, { label: string; tone: StatusTone }> = {
  in: { label: '入库', tone: 'success' },
  out: { label: '出库', tone: 'warning' },
  adjust: { label: '盘点调整', tone: 'info' },
  transfer_out: { label: '调拨出库', tone: 'warning' },
  transfer_in: { label: '调拨入库', tone: 'success' },
  convert_out: { label: '形态转出', tone: 'neutral' },
  convert_in: { label: '形态转入', tone: 'info' },
};

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function optional(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

type InventoryTab = 'balances' | 'ledger' | 'limits';
type ActiveDrawer = 'move' | 'transfer' | 'convert' | 'limit' | null;

export default function InventoryPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<InventoryTab>('balances');
  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>(null);
  const [deleteConfirmLimit, setDeleteConfirmLimit] = useState<InventoryStockLimit | null>(null);

  /* 各页签筛选 */
  const [balanceFilters, setBalanceFilters] = useState<FilterValues>({
    keyword: '',
    warehouseId: '',
    quality: '',
  });
  const [ledgerFilters, setLedgerFilters] = useState<FilterValues>({
    keyword: '',
    direction: '',
    quality: '',
  });
  const [limitFilters, setLimitFilters] = useState<FilterValues>({
    keyword: '',
    status: '',
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['inventory'] });
  };

  const balancesQuery = useQuery({
    queryKey: ['inventory', 'balances'],
    queryFn: () => inventoryApi.balances({ limit: 200 }),
  });
  const ledgerQuery = useQuery({
    queryKey: ['inventory', 'ledger'],
    queryFn: () => inventoryApi.ledger({ limit: 100 }),
  });
  const limitsQuery = useQuery({
    queryKey: ['inventory', 'limits'],
    queryFn: inventoryApi.stockLimits,
  });
  const alertsQuery = useQuery({
    queryKey: ['inventory', 'alerts'],
    queryFn: inventoryApi.stockAlerts,
  });

  const balances = useMemo(() => balancesQuery.data ?? [], [balancesQuery.data]);
  const ledgerRows = useMemo(() => ledgerQuery.data ?? [], [ledgerQuery.data]);
  const limits = useMemo(() => limitsQuery.data ?? [], [limitsQuery.data]);
  const alerts = useMemo(() => alertsQuery.data ?? [], [alertsQuery.data]);

  /* 聚合仓库/物料/SKU 名称字典（告别截断 UUID，支持下拉选择） */
  const entityOptions = useMemo(() => {
    const whMap = new Map<string, string>();
    const matMap = new Map<string, string>();
    const skuMap = new Map<string, string>();
    for (const row of balances) {
      whMap.set(row.warehouseId, row.warehouseName || row.warehouseId);
      matMap.set(row.materialId, row.materialName || row.materialId);
      if (row.skuId) skuMap.set(row.skuId, row.skuName || row.skuId);
    }
    for (const row of ledgerRows) {
      if (!whMap.has(row.warehouseId)) whMap.set(row.warehouseId, row.warehouseName || row.warehouseId);
      if (!matMap.has(row.materialId)) matMap.set(row.materialId, row.materialName || row.materialId);
      if (row.skuId && !skuMap.has(row.skuId)) skuMap.set(row.skuId, row.skuName || row.skuId);
    }
    for (const row of limits) {
      if (row.warehouseId && !whMap.has(row.warehouseId)) {
        whMap.set(row.warehouseId, row.warehouseName || row.warehouseId);
      }
      if (!matMap.has(row.materialId)) matMap.set(row.materialId, row.materialName || row.materialId);
      if (row.skuId && !skuMap.has(row.skuId)) skuMap.set(row.skuId, row.skuName || row.skuId);
    }
    return {
      warehouses: Array.from(whMap.entries()).map(([id, name]) => ({ id, name })),
      materials: Array.from(matMap.entries()).map(([id, name]) => ({ id, name })),
      skus: Array.from(skuMap.entries()).map(([id, name]) => ({ id, name })),
      whMap,
      matMap,
      skuMap,
    };
  }, [balances, ledgerRows, limits]);

  /* 表单状态（仅在对应 FormDrawer 内展示） */
  const [opType, setOpType] = useState<'inbound' | 'outbound' | 'stocktake'>('inbound');
  const [opForm, setOpForm] = useState({
    warehouseId: '',
    materialId: '',
    skuId: '',
    quality: 'good' as InventoryQuality,
    qty: '',
    note: '',
  });
  const [transferForm, setTransferForm] = useState({
    fromWarehouseId: '',
    toWarehouseId: '',
    materialId: '',
    skuId: '',
    quality: 'good' as InventoryQuality,
    qty: '',
    note: '',
  });
  const [convertForm, setConvertForm] = useState({
    warehouseId: '',
    materialId: '',
    skuId: '',
    fromQuality: 'good' as InventoryQuality,
    toQuality: 'defect' as InventoryQuality,
    qty: '',
    note: '',
  });
  const [limitForm, setLimitForm] = useState({
    warehouseId: '',
    materialId: '',
    skuId: '',
    quality: 'good' as InventoryQuality,
    minQty: '',
    maxQty: '',
    enabled: true,
  });

  const opMutation = useMutation({
    mutationFn: async () => {
      const base = {
        warehouseId: opForm.warehouseId.trim(),
        materialId: opForm.materialId.trim(),
        skuId: optional(opForm.skuId),
        quality: opForm.quality,
        note: optional(opForm.note),
      };
      if (opType === 'stocktake') {
        return inventoryApi.stocktake({ ...base, countedQty: opForm.qty.trim() });
      }
      const payload = { ...base, qty: opForm.qty.trim() };
      return opType === 'inbound' ? inventoryApi.inbound(payload) : inventoryApi.outbound(payload);
    },
    onSuccess: () => {
      toast.success(opType === 'stocktake' ? '盘点调整已完成' : opType === 'inbound' ? '入库成功' : '出库成功');
      setActiveDrawer(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const transferMutation = useMutation({
    mutationFn: () =>
      inventoryApi.transfer({
        fromWarehouseId: transferForm.fromWarehouseId.trim(),
        toWarehouseId: transferForm.toWarehouseId.trim(),
        materialId: transferForm.materialId.trim(),
        skuId: optional(transferForm.skuId),
        quality: transferForm.quality,
        qty: transferForm.qty.trim(),
        note: optional(transferForm.note),
      }),
    onSuccess: () => {
      toast.success('调拨完成，已生成调拨出/入库流水');
      setActiveDrawer(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const convertMutation = useMutation({
    mutationFn: () =>
      inventoryApi.convert({
        warehouseId: convertForm.warehouseId.trim(),
        materialId: convertForm.materialId.trim(),
        skuId: optional(convertForm.skuId),
        fromQuality: convertForm.fromQuality,
        toQuality: convertForm.toQuality,
        qty: convertForm.qty.trim(),
        note: optional(convertForm.note),
      }),
    onSuccess: () => {
      toast.success('形态转换完成，已生成双向流水');
      setActiveDrawer(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const limitMutation = useMutation({
    mutationFn: () => {
      const payload: StockLimitPayload = {
        warehouseId: optional(limitForm.warehouseId) ?? null,
        materialId: limitForm.materialId.trim(),
        skuId: optional(limitForm.skuId) ?? null,
        quality: limitForm.quality,
        minQty: optional(limitForm.minQty) ?? null,
        maxQty: optional(limitForm.maxQty) ?? null,
        enabled: limitForm.enabled,
      };
      return inventoryApi.upsertStockLimit(payload);
    },
    onSuccess: () => {
      toast.success('安全库存规则已保存');
      setActiveDrawer(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const deleteLimitMutation = useMutation({
    mutationFn: (id: string) => inventoryApi.deleteStockLimit(id),
    onSuccess: () => {
      toast.success('安全库存规则已删除');
      setDeleteConfirmLimit(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  /* 行内上下文快捷打开抽屉（自动预填仓库、物料、SKU、质量） */
  const openMoveForRow = (row: InventoryBalance, type: 'inbound' | 'outbound' | 'stocktake') => {
    setOpType(type);
    setOpForm({
      warehouseId: row.warehouseId,
      materialId: row.materialId,
      skuId: row.skuId ?? '',
      quality: row.quality,
      qty: '',
      note: '',
    });
    setActiveDrawer('move');
  };

  const openTransferForRow = (row: InventoryBalance) => {
    setTransferForm({
      fromWarehouseId: row.warehouseId,
      toWarehouseId: '',
      materialId: row.materialId,
      skuId: row.skuId ?? '',
      quality: row.quality,
      qty: '',
      note: '',
    });
    setActiveDrawer('transfer');
  };

  const openConvertForRow = (row: InventoryBalance) => {
    setConvertForm({
      warehouseId: row.warehouseId,
      materialId: row.materialId,
      skuId: row.skuId ?? '',
      fromQuality: row.quality,
      toQuality: row.quality === 'good' ? 'defect' : 'good',
      qty: '',
      note: '',
    });
    setActiveDrawer('convert');
  };

  const openLimitForRow = (row?: InventoryBalance | InventoryStockLimit) => {
    if (row && 'minQty' in row) {
      setLimitForm({
        warehouseId: row.warehouseId ?? '',
        materialId: row.materialId,
        skuId: row.skuId ?? '',
        quality: row.quality,
        minQty: row.minQty ?? '',
        maxQty: row.maxQty ?? '',
        enabled: row.enabled,
      });
    } else if (row) {
      setLimitForm({
        warehouseId: row.warehouseId,
        materialId: row.materialId,
        skuId: row.skuId ?? '',
        quality: row.quality,
        minQty: '',
        maxQty: '',
        enabled: true,
      });
    } else {
      setLimitForm({
        warehouseId: '',
        materialId: entityOptions.materials[0]?.id ?? '',
        skuId: '',
        quality: 'good',
        minQty: '',
        maxQty: '',
        enabled: true,
      });
    }
    setActiveDrawer('limit');
  };

  /* 筛选结果 */
  const filteredBalances = useMemo(() => {
    const kw = (balanceFilters.keyword ?? '').trim().toLowerCase();
    return balances.filter((row) => {
      if (balanceFilters.warehouseId && row.warehouseId !== balanceFilters.warehouseId) return false;
      if (balanceFilters.quality && row.quality !== balanceFilters.quality) return false;
      const wh = (row.warehouseName || entityOptions.whMap.get(row.warehouseId) || row.warehouseId).toLowerCase();
      const mat = (row.materialName || entityOptions.matMap.get(row.materialId) || row.materialId).toLowerCase();
      const sku = (row.skuName || (row.skuId ? entityOptions.skuMap.get(row.skuId) : '') || '').toLowerCase();
      if (kw && !wh.includes(kw) && !mat.includes(kw) && !sku.includes(kw)) return false;
      return true;
    });
  }, [balances, balanceFilters, entityOptions]);

  const filteredLedger = useMemo(() => {
    const kw = (ledgerFilters.keyword ?? '').trim().toLowerCase();
    return ledgerRows.filter((row) => {
      if (ledgerFilters.direction && row.direction !== ledgerFilters.direction) return false;
      if (ledgerFilters.quality && row.quality !== ledgerFilters.quality) return false;
      const mat = (row.materialName || entityOptions.matMap.get(row.materialId) || row.materialId).toLowerCase();
      const note = (row.note ?? '').toLowerCase();
      if (kw && !mat.includes(kw) && !note.includes(kw)) return false;
      return true;
    });
  }, [ledgerRows, ledgerFilters, entityOptions]);

  const filteredLimits = useMemo(() => {
    const kw = (limitFilters.keyword ?? '').trim().toLowerCase();
    return limits.filter((row) => {
      if (limitFilters.status && row.status !== limitFilters.status) return false;
      const mat = (row.materialName || entityOptions.matMap.get(row.materialId) || row.materialId).toLowerCase();
      if (kw && !mat.includes(kw)) return false;
      return true;
    });
  }, [limits, limitFilters, entityOptions]);

  /* 筛选栏定义 */
  const balanceFilterFields: FilterField[] = useMemo(
    () => [
      { key: 'keyword', label: '搜索物料 / 规格', placeholder: '搜索物料名称、仓库或 SKU…' },
      {
        key: 'warehouseId',
        label: '仓库',
        type: 'select',
        options: entityOptions.warehouses.map((w) => ({ value: w.id, label: w.name })),
      },
      {
        key: 'quality',
        label: '质量状态',
        type: 'select',
        options: [
          { value: 'good', label: '良品' },
          { value: 'defect', label: '不良品' },
        ],
      },
    ],
    [entityOptions.warehouses],
  );

  const ledgerFilterFields: FilterField[] = [
    { key: 'keyword', label: '搜索物料 / 备注', placeholder: '搜索物料名称或出入库备注…' },
    {
      key: 'direction',
      label: '业务类型',
      type: 'select',
      options: Object.entries(DIRECTION_MAP).map(([value, meta]) => ({ value, label: meta.label })),
    },
    {
      key: 'quality',
      label: '质量状态',
      type: 'select',
      options: [
        { value: 'good', label: '良品' },
        { value: 'defect', label: '不良品' },
      ],
    },
  ];

  const limitFilterFields: FilterField[] = [
    { key: 'keyword', label: '搜索物料', placeholder: '搜索物料名称…' },
    {
      key: 'status',
      label: '预警状态',
      type: 'select',
      options: [
        { value: 'low', label: '低于安全下限' },
        { value: 'high', label: '高于安全上限' },
        { value: 'normal', label: '库存正常' },
      ],
    },
  ];

  /* 列定义 */
  const balanceColumns: Array<DataTableColumn<InventoryBalance>> = [
    {
      id: 'warehouse',
      header: '仓库',
      cell: ({ row }) => (
        <span className="font-medium text-ink">
          {row.original.warehouseName || entityOptions.whMap.get(row.original.warehouseId) || row.original.warehouseId}
        </span>
      ),
    },
    {
      id: 'material',
      header: '物料',
      cell: ({ row }) => (
        <span className="font-medium text-ink">
          {row.original.materialName || entityOptions.matMap.get(row.original.materialId) || row.original.materialId}
        </span>
      ),
    },
    {
      id: 'sku',
      header: 'SKU 规格',
      cell: ({ row }) => (
        <span className="text-ink-2">
          {row.original.skuName || (row.original.skuId ? entityOptions.skuMap.get(row.original.skuId) ?? row.original.skuId : '默认规格')}
        </span>
      ),
    },
    {
      id: 'quality',
      header: '质量状态',
      cell: ({ row }) => {
        const meta = QUALITY_MAP[row.original.quality] ?? { label: row.original.quality, tone: 'neutral' as StatusTone };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'qty',
      header: '当前结存',
      cell: ({ row }) => (
        <div className="num">
          <span className="font-semibold text-ink">{row.original.qty}</span>
          {Number(row.original.lockedQty) > 0 && (
            <span className="ml-1.5 text-xs text-ink-3">锁定 {row.original.lockedQty}</span>
          )}
        </div>
      ),
    },
    {
      id: 'updatedAt',
      header: '更新时间',
      cell: ({ row }) => <span className="num text-xs text-ink-3">{formatTime(row.original.updatedAt)}</span>,
    },
    {
      id: 'actions',
      header: '快捷操作',
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => openMoveForRow(row.original, 'outbound')}>
            出库
          </Button>
          <Button size="sm" variant="ghost" onClick={() => openTransferForRow(row.original)}>
            调拨
          </Button>
          <Button size="sm" variant="ghost" onClick={() => openConvertForRow(row.original)}>
            转换
          </Button>
          <Button size="sm" variant="ghost" onClick={() => openLimitForRow(row.original)}>
            预警
          </Button>
        </div>
      ),
    },
  ];

  const ledgerColumns: Array<DataTableColumn<InventoryLedgerRow>> = [
    {
      id: 'direction',
      header: '业务类型',
      cell: ({ row }) => {
        const meta = DIRECTION_MAP[row.original.direction] ?? {
          label: row.original.direction,
          tone: 'neutral' as StatusTone,
        };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'warehouse',
      header: '仓库',
      cell: ({ row }) => (
        <span className="text-ink">
          {row.original.warehouseName || entityOptions.whMap.get(row.original.warehouseId) || row.original.warehouseId}
        </span>
      ),
    },
    {
      id: 'material',
      header: '物料 / SKU',
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-ink">
            {row.original.materialName || entityOptions.matMap.get(row.original.materialId) || row.original.materialId}
          </p>
          {row.original.skuId && (
            <p className="text-xs text-ink-3">
              {row.original.skuName || entityOptions.skuMap.get(row.original.skuId) || row.original.skuId}
            </p>
          )}
        </div>
      ),
    },
    {
      id: 'quality',
      header: '质量',
      cell: ({ row }) => {
        const meta = QUALITY_MAP[row.original.quality] ?? { label: row.original.quality, tone: 'neutral' as StatusTone };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'qty',
      header: '变动量',
      cell: ({ row }) => (
        <span className={`num font-medium ${String(row.original.qty).startsWith('-') ? 'text-warning' : 'text-success'}`}>
          {row.original.qty}
        </span>
      ),
    },
    {
      id: 'after',
      header: '变动后结存',
      cell: ({ row }) => <span className="num font-medium text-ink">{row.original.balanceAfter}</span>,
    },
    {
      id: 'note',
      header: '来源 / 备注',
      cell: ({ row }) => (
        <span className="text-xs text-ink-2">
          {row.original.sourceRecordId ? `[${row.original.sourceRecordId}] ` : ''}
          {row.original.note || '—'}
        </span>
      ),
    },
    {
      id: 'createdAt',
      header: '时间',
      cell: ({ row }) => <span className="num text-xs text-ink-3">{formatTime(row.original.createdAt)}</span>,
    },
  ];

  const limitColumns: Array<DataTableColumn<InventoryStockLimit>> = [
    {
      id: 'material',
      header: '物料',
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-ink">
            {row.original.materialName || entityOptions.matMap.get(row.original.materialId) || row.original.materialId}
          </p>
          <p className="text-xs text-ink-3">
            {row.original.warehouseId
              ? row.original.warehouseName || entityOptions.whMap.get(row.original.warehouseId) || row.original.warehouseId
              : '全部仓库'}
            {' · '}
            {row.original.skuId
              ? row.original.skuName || entityOptions.skuMap.get(row.original.skuId) || row.original.skuId
              : '全部 SKU'}
          </p>
        </div>
      ),
    },
    {
      id: 'quality',
      header: '质量状态',
      cell: ({ row }) => {
        const meta = QUALITY_MAP[row.original.quality] ?? { label: row.original.quality, tone: 'neutral' as StatusTone };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'currentQty',
      header: '当前结存',
      cell: ({ row }) => <span className="num font-semibold text-ink">{row.original.currentQty}</span>,
    },
    {
      id: 'range',
      header: '安全下限 / 上限',
      cell: ({ row }) => (
        <span className="num text-ink-2">
          {row.original.minQty ?? '—'} / {row.original.maxQty ?? '—'}
        </span>
      ),
    },
    {
      id: 'status',
      header: '预警状态',
      cell: ({ row }) => {
        if (!row.original.enabled) return <StatusTag tone="neutral" label="已停用" />;
        if (row.original.status === 'low') return <StatusTag tone="danger" label="低于安全下限" />;
        if (row.original.status === 'high') return <StatusTag tone="warning" label="高于安全上限" />;
        return <StatusTag tone="success" label="库存正常" />;
      },
    },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => openLimitForRow(row.original)}>
            编辑
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="删除安全库存规则"
            onClick={() => setDeleteConfirmLimit(row.original)}
          >
            <Trash2 className="h-4 w-4 text-danger" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="库存台账"
        description="按仓库、物料、SKU 与质量维度管理实时结存、变动流水与安全库存预警。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => openLimitForRow()}>
              <ShieldAlert className="h-4 w-4" /> 安全库存
            </Button>
            <Button variant="outline" onClick={() => setActiveDrawer('convert')}>
              <Repeat className="h-4 w-4" /> 形态转换
            </Button>
            <Button variant="outline" onClick={() => setActiveDrawer('transfer')}>
              <ArrowLeftRight className="h-4 w-4" /> 仓库调拨
            </Button>
            <Button
              onClick={() => {
                setOpType('inbound');
                setActiveDrawer('move');
              }}
            >
              <PackagePlus className="h-4 w-4" /> 出入库 / 盘点
            </Button>
          </div>
        }
      />

      {/* 精简语义色预警横幅（深浅双主题兼容） */}
      {alerts.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-warning/30 bg-warning/10 px-4 py-3">
          <div className="flex items-center gap-2.5 text-sm text-ink">
            <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
            <span>
              当前有 <strong className="num text-warning">{alerts.length}</strong> 项物料触发安全库存预警：
              {alerts
                .slice(0, 2)
                .map(
                  (a) =>
                    `${a.materialName || entityOptions.matMap.get(a.materialId) || a.materialId}（结存 ${a.currentQty}${
                      a.alertType === 'low' ? ` < 下限 ${a.minQty ?? '—'}` : ` > 上限 ${a.maxQty ?? '—'}`
                    }）`,
                )
                .join('；')}
              {alerts.length > 2 ? ` 等 ${alerts.length} 项` : ''}
            </span>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setActiveTab('limits');
              setLimitFilters({ keyword: '', status: 'low' });
            }}
          >
            查看预警规则
          </Button>
        </div>
      )}

      {/* 3 个分段页签 */}
      <div className="inline-flex rounded-control border border-line bg-muted/60 p-1">
        {(
          [
            ['balances', `库存余额（${balances.length}）`],
            ['ledger', '库存流水'],
            ['limits', `安全库存规则（${limits.length}）`],
          ] as Array<[InventoryTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key)}
            className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
              activeTab === key ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === 'balances' && (
        <div className="space-y-4">
          <FilterBar
            fields={balanceFilterFields}
            value={balanceFilters}
            onChange={setBalanceFilters}
            onReset={() => setBalanceFilters({ keyword: '', warehouseId: '', quality: '' })}
          />
          <DataTable
            columns={balanceColumns}
            data={filteredBalances}
            rowKey={(row) => row.id}
            loading={balancesQuery.isLoading}
            emptyTitle="暂无库存余额"
            emptyDescription="点击右上角「出入库 / 盘点」登记首批入库单据。"
          />
        </div>
      )}

      {activeTab === 'ledger' && (
        <div className="space-y-4">
          <FilterBar
            fields={ledgerFilterFields}
            value={ledgerFilters}
            onChange={setLedgerFilters}
            onReset={() => setLedgerFilters({ keyword: '', direction: '', quality: '' })}
          />
          <DataTable
            columns={ledgerColumns}
            data={filteredLedger}
            rowKey={(row) => row.id}
            loading={ledgerQuery.isLoading}
            emptyTitle="暂无库存流水"
            emptyDescription="入库、出库、调拨、形态转换及盘点记录将自动按时间倒序展示在此。"
          />
        </div>
      )}

      {activeTab === 'limits' && (
        <div className="space-y-4">
          <FilterBar
            fields={limitFilterFields}
            value={limitFilters}
            onChange={setLimitFilters}
            onReset={() => setLimitFilters({ keyword: '', status: '' })}
          />
          <DataTable
            columns={limitColumns}
            data={filteredLimits}
            rowKey={(row) => row.id}
            loading={limitsQuery.isLoading}
            emptyTitle="暂无安全库存规则"
            emptyDescription="点击右上角「安全库存」配置上下限阈值以开启自动预警。"
          />
        </div>
      )}

      {/* 抽屉 1：出入库 / 盘点 */}
      <FormDrawer
        open={activeDrawer === 'move'}
        title="出入库与实盘调整"
        description="默认拦截负库存；盘点调整将按实盘数量生成差异流水。"
        width="md"
        onClose={() => setActiveDrawer(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setActiveDrawer(null)}>
              取消
            </Button>
            <Button
              disabled={opMutation.isPending || !opForm.warehouseId || !opForm.materialId || !opForm.qty.trim()}
              onClick={() => opMutation.mutate()}
            >
              {opMutation.isPending
                ? '提交中…'
                : opType === 'stocktake'
                  ? '提交盘点'
                  : opType === 'inbound'
                    ? '确认入库'
                    : '确认出库'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['inbound', '入库'],
                ['outbound', '出库'],
                ['stocktake', '实盘调整'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setOpType(key)}
                className={`rounded-control border py-2 text-[13px] font-medium transition ${
                  opType === key
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-line bg-surface text-ink-2 hover:bg-muted'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <FormField label="仓库" required>
            <Select
              value={opForm.warehouseId}
              onChange={(e) => setOpForm({ ...opForm, warehouseId: e.target.value })}
            >
              <option value="">请选择仓库</option>
              {entityOptions.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="物料" required>
            <Select
              value={opForm.materialId}
              onChange={(e) => setOpForm({ ...opForm, materialId: e.target.value })}
            >
              <option value="">请选择物料</option>
              {entityOptions.materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="SKU 规格">
              <Select value={opForm.skuId} onChange={(e) => setOpForm({ ...opForm, skuId: e.target.value })}>
                <option value="">默认规格</option>
                {entityOptions.skus.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="质量状态" required>
              <Select
                value={opForm.quality}
                onChange={(e) => setOpForm({ ...opForm, quality: e.target.value as InventoryQuality })}
              >
                <option value="good">良品</option>
                <option value="defect">不良品</option>
              </Select>
            </FormField>
          </div>
          <FormField label={opType === 'stocktake' ? '实盘数量' : '操作数量'} required>
            <Input
              type="number"
              min="0"
              step="any"
              className="num"
              placeholder={opType === 'stocktake' ? '输入盘点后的实际库存数' : '输入本次变动数量'}
              value={opForm.qty}
              onChange={(e) => setOpForm({ ...opForm, qty: e.target.value })}
            />
          </FormField>
          <FormField label="备注说明">
            <Input
              placeholder="例如：采购入库批次号或工单领料原因（可选）"
              value={opForm.note}
              onChange={(e) => setOpForm({ ...opForm, note: e.target.value })}
            />
          </FormField>
        </div>
      </FormDrawer>

      {/* 抽屉 2：仓库调拨 */}
      <FormDrawer
        open={activeDrawer === 'transfer'}
        title="仓库调拨"
        description="同一事务完成调出仓扣减与调入仓增加，自动记录双向流水。"
        width="md"
        onClose={() => setActiveDrawer(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setActiveDrawer(null)}>
              取消
            </Button>
            <Button
              disabled={
                transferMutation.isPending ||
                !transferForm.fromWarehouseId ||
                !transferForm.toWarehouseId ||
                transferForm.fromWarehouseId === transferForm.toWarehouseId ||
                !transferForm.materialId ||
                !transferForm.qty.trim()
              }
              onClick={() => transferMutation.mutate()}
            >
              {transferMutation.isPending ? '调拨中…' : '确认调拨'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="调出仓库" required>
              <Select
                value={transferForm.fromWarehouseId}
                onChange={(e) => setTransferForm({ ...transferForm, fromWarehouseId: e.target.value })}
              >
                <option value="">选择调出仓</option>
                {entityOptions.warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="调入仓库" required>
              <Select
                value={transferForm.toWarehouseId}
                onChange={(e) => setTransferForm({ ...transferForm, toWarehouseId: e.target.value })}
              >
                <option value="">选择调入仓</option>
                {entityOptions.warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
          <FormField label="物料" required>
            <Select
              value={transferForm.materialId}
              onChange={(e) => setTransferForm({ ...transferForm, materialId: e.target.value })}
            >
              <option value="">请选择物料</option>
              {entityOptions.materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="SKU 规格">
              <Select
                value={transferForm.skuId}
                onChange={(e) => setTransferForm({ ...transferForm, skuId: e.target.value })}
              >
                <option value="">默认规格</option>
                {entityOptions.skus.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="质量状态" required>
              <Select
                value={transferForm.quality}
                onChange={(e) => setTransferForm({ ...transferForm, quality: e.target.value as InventoryQuality })}
              >
                <option value="good">良品</option>
                <option value="defect">不良品</option>
              </Select>
            </FormField>
          </div>
          <FormField label="调拨数量" required>
            <Input
              type="number"
              min="0"
              step="any"
              className="num"
              placeholder="输入调拨数量"
              value={transferForm.qty}
              onChange={(e) => setTransferForm({ ...transferForm, qty: e.target.value })}
            />
          </FormField>
          <FormField label="调拨备注">
            <Input
              placeholder="可选"
              value={transferForm.note}
              onChange={(e) => setTransferForm({ ...transferForm, note: e.target.value })}
            />
          </FormField>
        </div>
      </FormDrawer>

      {/* 抽屉 3：形态转换 */}
      <FormDrawer
        open={activeDrawer === 'convert'}
        title="质量形态转换"
        description="在良品与不良品之间进行同仓互转，总库存数量保持守恒。"
        width="md"
        onClose={() => setActiveDrawer(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setActiveDrawer(null)}>
              取消
            </Button>
            <Button
              disabled={
                convertMutation.isPending ||
                convertForm.fromQuality === convertForm.toQuality ||
                !convertForm.warehouseId ||
                !convertForm.materialId ||
                !convertForm.qty.trim()
              }
              onClick={() => convertMutation.mutate()}
            >
              {convertMutation.isPending ? '转换中…' : '确认转换'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="转出状态" required>
              <Select
                value={convertForm.fromQuality}
                onChange={(e) => {
                  const from = e.target.value as InventoryQuality;
                  setConvertForm({ ...convertForm, fromQuality: from, toQuality: from === 'good' ? 'defect' : 'good' });
                }}
              >
                <option value="good">良品</option>
                <option value="defect">不良品</option>
              </Select>
            </FormField>
            <FormField label="转入状态" required>
              <Select
                value={convertForm.toQuality}
                onChange={(e) => setConvertForm({ ...convertForm, toQuality: e.target.value as InventoryQuality })}
              >
                <option value="defect">不良品</option>
                <option value="good">良品</option>
              </Select>
            </FormField>
          </div>
          <FormField label="所在仓库" required>
            <Select
              value={convertForm.warehouseId}
              onChange={(e) => setConvertForm({ ...convertForm, warehouseId: e.target.value })}
            >
              <option value="">请选择仓库</option>
              {entityOptions.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="物料" required>
            <Select
              value={convertForm.materialId}
              onChange={(e) => setConvertForm({ ...convertForm, materialId: e.target.value })}
            >
              <option value="">请选择物料</option>
              {entityOptions.materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="转换数量" required>
            <Input
              type="number"
              min="0"
              step="any"
              className="num"
              placeholder="输入转换数量"
              value={convertForm.qty}
              onChange={(e) => setConvertForm({ ...convertForm, qty: e.target.value })}
            />
          </FormField>
          <FormField label="质检说明">
            <Input
              placeholder="例如：复检合格返修入良品（可选）"
              value={convertForm.note}
              onChange={(e) => setConvertForm({ ...convertForm, note: e.target.value })}
            />
          </FormField>
        </div>
      </FormDrawer>

      {/* 抽屉 4：安全库存配置 */}
      <FormDrawer
        open={activeDrawer === 'limit'}
        title="安全库存预警规则"
        description="结存低于下限或高于上限时自动提醒仓管员补货或控制采购。"
        width="md"
        onClose={() => setActiveDrawer(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setActiveDrawer(null)}>
              取消
            </Button>
            <Button
              disabled={limitMutation.isPending || !limitForm.materialId}
              onClick={() => limitMutation.mutate()}
            >
              {limitMutation.isPending ? '保存中…' : '保存规则'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="监控物料" required>
            <Select
              value={limitForm.materialId}
              onChange={(e) => setLimitForm({ ...limitForm, materialId: e.target.value })}
            >
              <option value="">请选择物料</option>
              {entityOptions.materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="监控仓库" hint="留空表示汇总全部仓库">
              <Select
                value={limitForm.warehouseId}
                onChange={(e) => setLimitForm({ ...limitForm, warehouseId: e.target.value })}
              >
                <option value="">全部仓库</option>
                {entityOptions.warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="质量状态">
              <Select
                value={limitForm.quality}
                onChange={(e) => setLimitForm({ ...limitForm, quality: e.target.value as InventoryQuality })}
              >
                <option value="good">良品</option>
                <option value="defect">不良品</option>
              </Select>
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="安全下限">
              <Input
                type="number"
                min="0"
                className="num"
                placeholder="低于此值触发缺料预警"
                value={limitForm.minQty}
                onChange={(e) => setLimitForm({ ...limitForm, minQty: e.target.value })}
              />
            </FormField>
            <FormField label="安全上限">
              <Input
                type="number"
                min="0"
                className="num"
                placeholder="高于此值触发积压预警"
                value={limitForm.maxQty}
                onChange={(e) => setLimitForm({ ...limitForm, maxQty: e.target.value })}
              />
            </FormField>
          </div>
          <div className="flex items-center justify-between rounded-xl border border-line bg-muted/45 px-4 py-3">
            <div>
              <p className="text-[13px] font-medium text-ink">启用自动预警</p>
              <p className="text-xs text-ink-3">开启后按库存变动实时校验并通知负责人</p>
            </div>
            <Switch
              checked={limitForm.enabled}
              onChange={(checked) => setLimitForm({ ...limitForm, enabled: checked })}
            />
          </div>
        </div>
      </FormDrawer>

      {/* 删除安全库存规则确认弹窗 */}
      <ConfirmDialog
        open={Boolean(deleteConfirmLimit)}
        title="确认删除安全库存规则"
        description={
          deleteConfirmLimit
            ? `删除物料「${deleteConfirmLimit.materialName || entityOptions.matMap.get(deleteConfirmLimit.materialId) || deleteConfirmLimit.materialId}」的预警规则后，将不再触发上下限提醒。`
            : ''
        }
        tone="danger"
        confirmLabel="确认删除"
        loading={deleteLimitMutation.isPending}
        onClose={() => setDeleteConfirmLimit(null)}
        onConfirm={() => {
          if (deleteConfirmLimit) deleteLimitMutation.mutate(deleteConfirmLimit.id);
        }}
      />
    </div>
  );
}
