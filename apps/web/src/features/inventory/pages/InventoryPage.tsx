import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, ArrowLeftRight, RefreshCw, Repeat, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import {
  inventoryApi,
  type InventoryQuality,
  type StockLimitPayload,
} from '@/features/inventory/api';

const inputClass =
  'w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-slate-400';

const QUALITY_LABEL: Record<string, string> = { good: '良品', defect: '不良品' };
const DIRECTION_LABEL: Record<string, string> = {
  in: '入库',
  out: '出库',
  adjust: '盘点调整',
  transfer_out: '调拨出库',
  transfer_in: '调拨入库',
  convert_out: '转换转出',
  convert_in: '转换转入',
};

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function compactId(value: string | null | undefined): string {
  if (!value) return '—';
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

function optional(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export default function InventoryPage() {
  const queryClient = useQueryClient();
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

  const [opType, setOpType] = useState<'inbound' | 'outbound' | 'stocktake'>('inbound');
  const [opForm, setOpForm] = useState({
    warehouseId: '',
    materialId: '',
    skuId: '',
    quality: 'good' as InventoryQuality,
    qty: '',
    note: '',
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
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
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
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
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
      toast.success('形态转换完成，已生成转换转出/转入流水');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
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
      toast.success('安全库存配置已保存');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const deleteLimitMutation = useMutation({
    mutationFn: (id: string) => inventoryApi.deleteStockLimit(id),
    onSuccess: () => {
      toast.success('安全库存配置已删除');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const balances = balancesQuery.data ?? [];
  const ledgerRows = ledgerQuery.data ?? [];
  const limits = limitsQuery.data ?? [];
  const alerts = alertsQuery.data ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="库存台账"
        description="按 SKU 与质量维度查看库存余额、流水，执行调拨/形态转换并维护安全库存上下限与预警。"
        actions={
          <Button variant="outline" onClick={refresh}>
            <RefreshCw className="mr-1 h-4 w-4" />
            刷新
          </Button>
        }
      />

      {alerts.length > 0 ? (
        <Card className="border-amber-300 bg-amber-50/60">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-amber-800">
              <AlertTriangle className="h-5 w-5" />
              当前库存预警（{alerts.length}）
            </CardTitle>
            <CardDescription>低/高库存事件已按阈值周期去重并通知仓管员。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {alerts.map((alert) => (
              <div
                key={`${alert.limitId}:${alert.alertType}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-white px-3 py-2 text-sm"
              >
                <span>
                  <span className={alert.alertType === 'low' ? 'font-medium text-red-600' : 'font-medium text-orange-600'}>
                    {alert.alertType === 'low' ? '低于安全下限' : '高于安全上限'}
                  </span>
                  {' · '}物料 {compactId(alert.materialId)}
                  {alert.skuId ? ` / SKU ${compactId(alert.skuId)}` : ''} / {QUALITY_LABEL[alert.quality]}
                  {' · '}当前 {alert.currentQty}
                  {alert.alertType === 'low' ? ` < 下限 ${alert.minQty ?? '—'}` : ` > 上限 ${alert.maxQty ?? '—'}`}
                </span>
                <span className="text-xs text-slate-500">
                  {alert.notified ? '已发送预警通知' : '等待通知'} · {formatTime(alert.lastAlertAt)}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>库存余额</CardTitle>
          <CardDescription>同一仓库、物料、SKU、质量状态维度精确余额；默认拦截负库存。</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b text-xs text-slate-500">
              <tr>
                <th className="py-2 pr-3">仓库</th>
                <th className="py-2 pr-3">物料</th>
                <th className="py-2 pr-3">SKU</th>
                <th className="py-2 pr-3">质量状态</th>
                <th className="py-2 pr-3 text-right">数量</th>
                <th className="py-2 pr-3">更新时间</th>
              </tr>
            </thead>
            <tbody>
              {balances.map((row) => (
                <tr key={row.id} className="border-b border-slate-100">
                  <td className="py-2 pr-3" title={row.warehouseId}>{compactId(row.warehouseId)}</td>
                  <td className="py-2 pr-3" title={row.materialId}>{compactId(row.materialId)}</td>
                  <td className="py-2 pr-3" title={row.skuId ?? undefined}>{row.skuId ? compactId(row.skuId) : '—'}</td>
                  <td className="py-2 pr-3">{QUALITY_LABEL[row.quality] ?? row.quality}</td>
                  <td className="py-2 pr-3 text-right font-medium">{row.qty}</td>
                  <td className="py-2 pr-3 text-slate-500">{formatTime(row.updatedAt)}</td>
                </tr>
              ))}
              {balances.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-400">
                    暂无库存余额
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>调拨</CardTitle>
            <CardDescription>单事务双仓库行锁，同时生成调拨出库/调拨入库流水。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex gap-2">
              <select
                className={inputClass}
                value={transferForm.quality}
                onChange={(event) =>
                  setTransferForm((prev) => ({ ...prev, quality: event.target.value as InventoryQuality }))
                }
              >
                <option value="good">良品</option>
                <option value="defect">不良品</option>
              </select>
              <input
                className={inputClass}
                placeholder="调拨数量"
                value={transferForm.qty}
                onChange={(event) => setTransferForm((prev) => ({ ...prev, qty: event.target.value }))}
              />
            </div>
            <input
              className={inputClass}
              placeholder="调出仓库 ID"
              value={transferForm.fromWarehouseId}
              onChange={(event) => setTransferForm((prev) => ({ ...prev, fromWarehouseId: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="调入仓库 ID"
              value={transferForm.toWarehouseId}
              onChange={(event) => setTransferForm((prev) => ({ ...prev, toWarehouseId: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="物料 ID"
              value={transferForm.materialId}
              onChange={(event) => setTransferForm((prev) => ({ ...prev, materialId: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="SKU ID（可选）"
              value={transferForm.skuId}
              onChange={(event) => setTransferForm((prev) => ({ ...prev, skuId: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="备注（可选）"
              value={transferForm.note}
              onChange={(event) => setTransferForm((prev) => ({ ...prev, note: event.target.value }))}
            />
            <Button
              className="w-full"
              disabled={
                transferMutation.isPending ||
                !transferForm.fromWarehouseId.trim() ||
                !transferForm.toWarehouseId.trim() ||
                !transferForm.materialId.trim() ||
                !transferForm.qty.trim()
              }
              onClick={() => transferMutation.mutate()}
            >
              <ArrowLeftRight className="mr-1 h-4 w-4" />
              {transferMutation.isPending ? '调拨中…' : '执行调拨'}
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>形态转换</CardTitle>
            <CardDescription>良品/不良品互转，总量守恒，生成转换转出/转入流水。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <select
                className={inputClass}
                value={convertForm.fromQuality}
                onChange={(event) =>
                  setConvertForm((prev) => ({ ...prev, fromQuality: event.target.value as InventoryQuality }))
                }
              >
                <option value="good">良品 → 转出</option>
                <option value="defect">不良品 → 转出</option>
              </select>
              <select
                className={inputClass}
                value={convertForm.toQuality}
                onChange={(event) =>
                  setConvertForm((prev) => ({ ...prev, toQuality: event.target.value as InventoryQuality }))
                }
              >
                <option value="defect">→ 不良品</option>
                <option value="good">→ 良品</option>
              </select>
            </div>
            <input
              className={inputClass}
              placeholder="仓库 ID"
              value={convertForm.warehouseId}
              onChange={(event) => setConvertForm((prev) => ({ ...prev, warehouseId: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="物料 ID"
              value={convertForm.materialId}
              onChange={(event) => setConvertForm((prev) => ({ ...prev, materialId: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="SKU ID（可选）"
              value={convertForm.skuId}
              onChange={(event) => setConvertForm((prev) => ({ ...prev, skuId: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="转换数量"
              value={convertForm.qty}
              onChange={(event) => setConvertForm((prev) => ({ ...prev, qty: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="备注（可选）"
              value={convertForm.note}
              onChange={(event) => setConvertForm((prev) => ({ ...prev, note: event.target.value }))}
            />
            <Button
              className="w-full"
              disabled={
                convertMutation.isPending ||
                convertForm.fromQuality === convertForm.toQuality ||
                !convertForm.warehouseId.trim() ||
                !convertForm.materialId.trim() ||
                !convertForm.qty.trim()
              }
              onClick={() => convertMutation.mutate()}
            >
              <Repeat className="mr-1 h-4 w-4" />
              {convertMutation.isPending ? '转换中…' : '执行转换'}
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>快捷出入库 / 盘点</CardTitle>
            <CardDescription>支持按 SKU 与质量状态入库、出库、实盘调整。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <select
                className={inputClass}
                value={opType}
                onChange={(event) => setOpType(event.target.value as 'inbound' | 'outbound' | 'stocktake')}
              >
                <option value="inbound">入库</option>
                <option value="outbound">出库</option>
                <option value="stocktake">盘点调整</option>
              </select>
              <select
                className={inputClass}
                value={opForm.quality}
                onChange={(event) =>
                  setOpForm((prev) => ({ ...prev, quality: event.target.value as InventoryQuality }))
                }
              >
                <option value="good">良品</option>
                <option value="defect">不良品</option>
              </select>
            </div>
            <input
              className={inputClass}
              placeholder="仓库 ID"
              value={opForm.warehouseId}
              onChange={(event) => setOpForm((prev) => ({ ...prev, warehouseId: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="物料 ID"
              value={opForm.materialId}
              onChange={(event) => setOpForm((prev) => ({ ...prev, materialId: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="SKU ID（可选）"
              value={opForm.skuId}
              onChange={(event) => setOpForm((prev) => ({ ...prev, skuId: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder={opType === 'stocktake' ? '实盘数量' : '数量'}
              value={opForm.qty}
              onChange={(event) => setOpForm((prev) => ({ ...prev, qty: event.target.value }))}
            />
            <input
              className={inputClass}
              placeholder="备注（可选）"
              value={opForm.note}
              onChange={(event) => setOpForm((prev) => ({ ...prev, note: event.target.value }))}
            />
            <Button
              className="w-full"
              disabled={
                opMutation.isPending ||
                !opForm.warehouseId.trim() ||
                !opForm.materialId.trim() ||
                !opForm.qty.trim()
              }
              onClick={() => opMutation.mutate()}
            >
              {opMutation.isPending ? '提交中…' : opType === 'stocktake' ? '提交盘点' : opType === 'inbound' ? '提交入库' : '提交出库'}
            </Button>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>安全库存配置</CardTitle>
            <CardDescription>可按仓库/SKU/质量状态设置上下限；留空表示不限该维度。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 md:grid-cols-2">
              <input
                className={inputClass}
                placeholder="仓库 ID（留空=全部仓库）"
                value={limitForm.warehouseId}
                onChange={(event) => setLimitForm((prev) => ({ ...prev, warehouseId: event.target.value }))}
              />
              <input
                className={inputClass}
                placeholder="物料 ID（必填）"
                value={limitForm.materialId}
                onChange={(event) => setLimitForm((prev) => ({ ...prev, materialId: event.target.value }))}
              />
              <input
                className={inputClass}
                placeholder="SKU ID（留空=全部 SKU）"
                value={limitForm.skuId}
                onChange={(event) => setLimitForm((prev) => ({ ...prev, skuId: event.target.value }))}
              />
              <select
                className={inputClass}
                value={limitForm.quality}
                onChange={(event) =>
                  setLimitForm((prev) => ({ ...prev, quality: event.target.value as InventoryQuality }))
                }
              >
                <option value="good">良品</option>
                <option value="defect">不良品</option>
              </select>
              <input
                className={inputClass}
                placeholder="安全库存下限"
                value={limitForm.minQty}
                onChange={(event) => setLimitForm((prev) => ({ ...prev, minQty: event.target.value }))}
              />
              <input
                className={inputClass}
                placeholder="安全库存上限"
                value={limitForm.maxQty}
                onChange={(event) => setLimitForm((prev) => ({ ...prev, maxQty: event.target.value }))}
              />
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input
                type="checkbox"
                checked={limitForm.enabled}
                onChange={(event) => setLimitForm((prev) => ({ ...prev, enabled: event.target.checked }))}
              />
              启用预警
            </label>
            <Button
              disabled={limitMutation.isPending || !limitForm.materialId.trim()}
              onClick={() => limitMutation.mutate()}
            >
              <Save className="mr-1 h-4 w-4" />
              {limitMutation.isPending ? '保存中…' : '保存安全库存配置'}
            </Button>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="border-b text-xs text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">范围</th>
                    <th className="py-2 pr-3 text-right">当前</th>
                    <th className="py-2 pr-3 text-right">下限/上限</th>
                    <th className="py-2 pr-3">状态</th>
                    <th className="py-2 pr-3" />
                  </tr>
                </thead>
                <tbody>
                  {limits.map((limit) => (
                    <tr key={limit.id} className="border-b border-slate-100">
                      <td className="py-2 pr-3 text-xs">
                        <div title={limit.materialId}>物料 {compactId(limit.materialId)}</div>
                        <div className="text-slate-400">
                          {limit.warehouseId ? `仓 ${compactId(limit.warehouseId)} · ` : '全部仓库 · '}
                          {limit.skuId ? `SKU ${compactId(limit.skuId)} · ` : '全部 SKU · '}
                          {QUALITY_LABEL[limit.quality]}
                        </div>
                      </td>
                      <td className="py-2 pr-3 text-right">{limit.currentQty}</td>
                      <td className="py-2 pr-3 text-right">
                        {limit.minQty ?? '—'} / {limit.maxQty ?? '—'}
                      </td>
                      <td className="py-2 pr-3">
                        <span
                          className={
                            limit.status === 'low'
                              ? 'font-medium text-red-600'
                              : limit.status === 'high'
                                ? 'font-medium text-orange-600'
                                : 'text-emerald-600'
                          }
                        >
                          {limit.status === 'low' ? '低库存' : limit.status === 'high' ? '高库存' : '正常'}
                          {!limit.enabled ? '（停用）' : ''}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => deleteLimitMutation.mutate(limit.id)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {limits.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-400">
                        尚未配置安全库存
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>库存流水</CardTitle>
            <CardDescription>只追加流水，包含调拨/形态转换双向记录与来源单号。</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="border-b text-xs text-slate-500">
                <tr>
                  <th className="py-2 pr-3">类型</th>
                  <th className="py-2 pr-3">仓库/物料</th>
                  <th className="py-2 pr-3 text-right">数量</th>
                  <th className="py-2 pr-3 text-right">结存</th>
                  <th className="py-2 pr-3">时间</th>
                </tr>
              </thead>
              <tbody>
                {ledgerRows.map((row) => (
                  <tr key={row.id} className="border-b border-slate-100">
                    <td className="py-2 pr-3">{DIRECTION_LABEL[row.direction] ?? row.direction}</td>
                    <td className="py-2 pr-3 text-xs" title={`${row.warehouseId} / ${row.materialId}`}>
                      {compactId(row.warehouseId)} / {compactId(row.materialId)}
                      {row.skuId ? ` / ${compactId(row.skuId)}` : ''} · {QUALITY_LABEL[row.quality]}
                    </td>
                    <td className="py-2 pr-3 text-right">{row.qty}</td>
                    <td className="py-2 pr-3 text-right">{row.balanceAfter}</td>
                    <td className="py-2 pr-3 text-xs text-slate-500">{formatTime(row.createdAt)}</td>
                  </tr>
                ))}
                {ledgerRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-400">
                      暂无库存流水
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}