import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, RefreshCw } from 'lucide-react';
import {
  Button,
  DataTable,
  EChart,
  ErrorState,
  FilterBar,
  PageHeader,
  StatusTag,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getDesignTokens } from '@/design/tokens';
import { crmApi, type CrmPerformance } from '@/features/crm/api';
import { useUiStore } from '@/stores/ui';

function formatMoney(value: unknown): string {
  const num = Number(value ?? 0);
  return Number.isFinite(num)
    ? `¥${num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '—';
}

const SEARCH_FIELDS: FilterField[] = [
  { key: 'keyword', label: '筛选部门 / 销售人员', placeholder: '输入部门或人员姓名快速过滤排行…' },
];

export default function CrmPerformancePage() {
  const theme = useUiStore((s) => s.theme);
  const tokens = useMemo(() => getDesignTokens(theme), [theme]);
  const [filters, setFilters] = useState<FilterValues>({ keyword: '' });

  const performanceQuery = useQuery({
    queryKey: ['crm', 'performance'],
    queryFn: crmApi.performance,
    retry: false,
  });

  const performance = performanceQuery.data;

  const funnelOption = useMemo(() => {
    const stages = performance?.funnel ?? [];
    return {
      tooltip: {
        trigger: 'axis' as const,
        axisPointer: { type: 'shadow' as const },
      },
      legend: {
        top: 0,
        right: 8,
        textStyle: { color: tokens.color.ink2, fontSize: 12 },
      },
      grid: { left: 84, right: 24, top: 34, bottom: 24 },
      xAxis: {
        type: 'value' as const,
        splitLine: { lineStyle: { color: tokens.color.line, type: 'dashed' as const } },
        axisLabel: { color: tokens.color.ink3, fontSize: 12 },
      },
      yAxis: {
        type: 'category' as const,
        inverse: true,
        data: stages.map((s) => `${s.label}（${s.count}）`),
        axisLine: { lineStyle: { color: tokens.color.line } },
        axisLabel: { color: tokens.color.ink, fontSize: 12 },
      },
      series: [
        {
          name: '预计金额（万元）',
          type: 'bar' as const,
          barMaxWidth: 26,
          itemStyle: { color: tokens.color.primary, borderRadius: [0, 6, 6, 0] },
          data: stages.map((s) => Number((s.amount / 10_000).toFixed(2))),
        },
      ],
    };
  }, [performance, tokens]);

  const kw = (filters.keyword ?? '').trim().toLowerCase();
  const deptRanking = useMemo(
    () => (performance?.deptRanking ?? []).filter((r) => !kw || r.orgName.toLowerCase().includes(kw)),
    [performance, kw],
  );
  const userRanking = useMemo(
    () => (performance?.userRanking ?? []).filter((r) => !kw || r.userName.toLowerCase().includes(kw)),
    [performance, kw],
  );

  const deptColumns: Array<DataTableColumn<CrmPerformance['deptRanking'][number]>> = [
    { id: 'orgName', header: '部门', cell: ({ row }) => <span className="font-medium text-ink">{row.original.orgName}</span> },
    { id: 'count', header: '合同数', cell: ({ row }) => <span className="num text-ink-2">{row.original.contractCount}</span> },
    { id: 'amount', header: '合同总额', cell: ({ row }) => <span className="num font-medium text-ink">{formatMoney(row.original.contractAmount)}</span> },
    { id: 'paid', header: '已回款', cell: ({ row }) => <span className="num text-success">{formatMoney(row.original.paidAmount)}</span> },
    { id: 'unpaid', header: '待回款', cell: ({ row }) => <span className="num text-warning">{formatMoney(row.original.unpaidAmount)}</span> },
    {
      id: 'rate',
      header: '回款率',
      cell: ({ row }) => (
        <StatusTag
          tone={row.original.collectionRate >= 75 ? 'success' : row.original.collectionRate >= 50 ? 'info' : 'warning'}
          className="num"
          label={`${row.original.collectionRate}%`}
        />
      ),
    },
  ];

  const userColumns: Array<DataTableColumn<CrmPerformance['userRanking'][number]>> = [
    { id: 'userName', header: '销售负责人', cell: ({ row }) => <span className="font-medium text-ink">{row.original.userName}</span> },
    { id: 'count', header: '合同数', cell: ({ row }) => <span className="num text-ink-2">{row.original.contractCount}</span> },
    { id: 'amount', header: '合同总额', cell: ({ row }) => <span className="num font-medium text-ink">{formatMoney(row.original.contractAmount)}</span> },
    { id: 'paid', header: '已回款', cell: ({ row }) => <span className="num text-success">{formatMoney(row.original.paidAmount)}</span> },
    { id: 'unpaid', header: '待回款', cell: ({ row }) => <span className="num text-warning">{formatMoney(row.original.unpaidAmount)}</span> },
    {
      id: 'rate',
      header: '回款率',
      cell: ({ row }) => (
        <StatusTag
          tone={row.original.collectionRate >= 75 ? 'success' : row.original.collectionRate >= 50 ? 'info' : 'warning'}
          className="num"
          label={`${row.original.collectionRate}%`}
        />
      ),
    },
  ];

  const collectionRate =
    performance && performance.summary.contractAmount > 0
      ? ((performance.summary.paidAmount / performance.summary.contractAmount) * 100).toFixed(1)
      : '0.0';

  return (
    <div className="space-y-5">
      <PageHeader
        title="业绩看板"
        description="按当前账号数据权限统计合同签约额、回款进度、商机转化漏斗与部门/个人排行。"
        actions={
          <div className="flex items-center gap-2">
            {performance && (
              <StatusTag
                tone="info"
                label={
                  performance.scope.unrestricted
                    ? '全部数据范围'
                    : `本部门及下级（${performance.scope.orgIds.length} 个组织）`
                }
              />
            )}
            <Button variant="outline" size="sm" onClick={() => void performanceQuery.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" /> 刷新数据
            </Button>
          </div>
        }
      />

      {performanceQuery.isError ? (
        <ErrorState
          title="业绩看板加载失败"
          description={(performanceQuery.error as Error).message}
          onRetry={() => void performanceQuery.refetch()}
        />
      ) : (
        <>
          {/* 4 张 KPI 磨砂卡 */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardContent className="py-4">
                <p className="text-xs text-ink-3">已审批合同数</p>
                <p className="num mt-1.5 text-2xl font-bold text-ink">
                  {performance?.summary.contractCount ?? 0}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-4">
                <p className="text-xs text-ink-3">合同签约总额</p>
                <p className="num mt-1.5 text-2xl font-bold text-ink">
                  {formatMoney(performance?.summary.contractAmount ?? 0)}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-4">
                <p className="text-xs text-ink-3">累计已回款（回款率 {collectionRate}%）</p>
                <p className="num mt-1.5 text-2xl font-bold text-success">
                  {formatMoney(performance?.summary.paidAmount ?? 0)}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-4">
                <p className="text-xs text-ink-3">待回款余额</p>
                <p className="num mt-1.5 text-2xl font-bold text-warning">
                  {formatMoney(performance?.summary.unpaidAmount ?? 0)}
                </p>
              </CardContent>
            </Card>
          </div>

          {/* 销售漏斗 EChart */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-primary" /> 销售转化漏斗（按商机阶段）
              </CardTitle>
              <CardDescription>展示各阶段商机数量及预计成交金额（单位：万元）。</CardDescription>
            </CardHeader>
            <CardContent>
              <EChart option={funnelOption} height={220} />
            </CardContent>
          </Card>

          <FilterBar
            fields={SEARCH_FIELDS}
            value={filters}
            onChange={setFilters}
            onReset={() => setFilters({ keyword: '' })}
          />

          {/* 部门与人员业绩排行双表 */}
          <div className="grid gap-5 xl:grid-cols-2">
            <div className="space-y-2.5">
              <h3 className="text-[15px] font-semibold text-ink">部门业绩排行</h3>
              <DataTable
                columns={deptColumns}
                data={deptRanking}
                rowKey={(row) => row.orgId ?? row.orgName}
                loading={performanceQuery.isLoading}
                emptyTitle="暂无部门业绩数据"
              />
            </div>

            <div className="space-y-2.5">
              <h3 className="text-[15px] font-semibold text-ink">销售人员排行</h3>
              <DataTable
                columns={userColumns}
                data={userRanking}
                rowKey={(row) => row.userId ?? row.userName}
                loading={performanceQuery.isLoading}
                emptyTitle="暂无人员业绩数据"
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
