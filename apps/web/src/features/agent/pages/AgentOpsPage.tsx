import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import {
  Button,
  DataTable,
  FilterBar,
  FormDrawer,
  PageHeader,
  StatusTag,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
  type StatusTone,
} from '@atlas/ui-web';
import { Card, CardContent } from '@/components/ui/card';
import { agentApi, type AgentRun, type AgentRunStep } from '@/features/agent/api';
import { queryKeys } from '@/lib/query';

const MODE_LABELS: Record<string, string> = {
  qa: '知识问答',
  action: '对话办事',
  config: '配置助手',
  guest: '访客客服',
};

const STEP_TYPE_LABELS: Record<string, string> = {
  model_attempt: '模型调用',
  retry_backoff: '退避重试',
  failover: '主备切流',
  tool_load: '工具加载',
  tool_discovery: '工具发现',
  tool_call: '工具执行',
  chart_query: '图表查询',
};

function statusTone(status: string): StatusTone {
  if (status === 'succeeded') return 'success';
  if (status === 'degraded') return 'warning';
  if (status === 'failed') return 'danger';
  if (status === 'running') return 'info';
  return 'neutral';
}

function statusLabel(status: string): string {
  return (
    { succeeded: '成功', degraded: '降级', failed: '失败', running: '运行中' }[status] ?? status
  );
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function stepSummary(step: AgentRunStep): string {
  const parts: string[] = [];
  if (step.type === 'model_attempt') {
    parts.push(`${step.provider === 'backup' ? '备用模型' : '主模型'} ${String(step.model ?? '')}`);
    parts.push(`第 ${String(step.attempt ?? 1)} 次`);
    parts.push(step.ok ? '成功' : `失败${step.status ? ` HTTP ${step.status}` : ''}`);
    if (step.latencyMs !== undefined) parts.push(`${step.latencyMs}ms`);
    if (step.error) parts.push(String(step.error));
  } else if (step.type === 'retry_backoff') {
    parts.push(`退避 ${String(step.delayMs ?? 0)}ms 后重试 ${String(step.model ?? '')}`);
  } else if (step.type === 'failover') {
    parts.push(`${String(step.from ?? '')} → ${String(step.to ?? '')}（${String(step.reason ?? '')}）`);
  } else if (step.type === 'tool_load' || step.type === 'tool_discovery') {
    parts.push(`${step.mode === 'auto' ? '自动发现' : '显式加载'}：${String(step.query ?? '')}`);
    if (step.toolCount !== undefined) parts.push(`命中 ${String(step.toolCount)} 个工具`);
  } else if (step.type === 'tool_call') {
    parts.push(`${String(step.serverCode ?? '')}/${String(step.toolName ?? '')}`);
  } else if (step.type === 'chart_query') {
    parts.push(`图表查询 ${String(step.objectCode ?? '')}（${String(step.chartType ?? '')}，${String(step.rowCount ?? 0)} 行）`);
  } else {
    parts.push(JSON.stringify(step));
  }
  return parts.join(' · ');
}

const FILTER_FIELDS: FilterField[] = [
  {
    key: 'mode',
    label: '运行模式',
    type: 'select',
    options: Object.entries(MODE_LABELS).map(([value, label]) => ({ value, label })),
  },
  {
    key: 'status',
    label: '执行状态',
    type: 'select',
    options: [
      { value: 'succeeded', label: '成功' },
      { value: 'degraded', label: '降级' },
      { value: 'failed', label: '失败' },
    ],
  },
];

export default function AgentOpsPage() {
  const [filters, setFilters] = useState<FilterValues>({ mode: '', status: '' });
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pageSize = 20;

  const mode = filters.mode ?? '';
  const status = filters.status ?? '';

  const runs = useQuery({
    queryKey: queryKeys.agent.runs({ mode, status, page, pageSize }),
    queryFn: () =>
      agentApi.runs({
        page,
        pageSize,
        ...(mode ? { mode } : {}),
        ...(status ? { status } : {}),
      }),
  });
  const detail = useQuery({
    queryKey: queryKeys.agent.run(selectedId ?? ''),
    queryFn: () => agentApi.run(selectedId ?? ''),
    enabled: Boolean(selectedId),
  });

  const summary = runs.data?.summary;

  const columns: Array<DataTableColumn<AgentRun>> = useMemo(
    () => [
      {
        id: 'createdAt',
        header: '时间',
        cell: ({ row }) => <span className="num whitespace-nowrap text-xs text-ink-2">{formatTime(row.original.createdAt)}</span>,
      },
      {
        id: 'mode',
        header: '模式',
        cell: ({ row }) => <span className="text-ink">{MODE_LABELS[row.original.mode] ?? row.original.mode}</span>,
      },
      {
        id: 'status',
        header: '状态',
        cell: ({ row }) => (
          <StatusTag label={statusLabel(row.original.status)} tone={statusTone(row.original.status)} />
        ),
      },
      {
        id: 'model',
        header: '模型',
        cell: ({ row }) => (
          <span className="num block max-w-[160px] truncate text-xs text-ink-2" title={row.original.model ?? ''}>
            {row.original.model ?? '—'}
          </span>
        ),
      },
      {
        id: 'failover',
        header: '切流',
        cell: ({ row }) =>
          row.original.failoverUsed ? (
            <StatusTag label="已切流" tone="warning" />
          ) : (
            <span className="text-ink-3">—</span>
          ),
      },
      {
        id: 'tools',
        header: '工具轮次',
        cell: ({ row }) => <span className="num text-ink-2">{row.original.toolCallCount}</span>,
      },
      {
        id: 'tokens',
        header: 'Token（入/出）',
        cell: ({ row }) => (
          <span className="num whitespace-nowrap text-xs text-ink-2">
            {row.original.promptTokens}/{row.original.completionTokens}
          </span>
        ),
      },
      {
        id: 'latency',
        header: '耗时',
        cell: ({ row }) => <span className="num whitespace-nowrap text-xs text-ink-2">{row.original.latencyMs} ms</span>,
      },
      {
        id: 'inputSummary',
        header: '输入摘要',
        cell: ({ row }) => (
          <span className="block max-w-[200px] truncate text-ink-2" title={row.original.inputSummary ?? ''}>
            {row.original.inputSummary ?? '—'}
          </span>
        ),
      },
      {
        id: 'actions',
        header: '操作',
        cell: ({ row }) => (
          <Button
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedId(row.original.id);
            }}
          >
            链路详情
          </Button>
        ),
      },
    ],
    [],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="运行观测台"
        description="追踪智能体每次运行的主备模型尝试、切流、工具调用、端到端耗时与 Token 消耗。"
        actions={
          <Button variant="outline" onClick={() => void runs.refetch()}>
            <RefreshCw className="h-4 w-4" /> 刷新
          </Button>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {[
          { label: '总运行次数', value: summary?.total ?? 0, hint: '当前筛选范围' },
          {
            label: '成功 / 降级',
            value: `${summary?.succeeded ?? 0} / ${summary?.degraded ?? 0}`,
            hint: `失败 ${summary?.failed ?? 0}`,
          },
          { label: '触发切流', value: summary?.failover ?? 0, hint: '主模型失败切备用' },
          { label: '平均延迟', value: `${summary?.avgLatencyMs ?? 0} ms`, hint: '端到端耗时' },
          {
            label: 'Token 总量',
            value: (summary?.promptTokens ?? 0) + (summary?.completionTokens ?? 0),
            hint: `输入 ${summary?.promptTokens ?? 0} / 输出 ${summary?.completionTokens ?? 0}`,
          },
        ].map((item) => (
          <Card key={item.label}>
            <CardContent className="p-4">
              <p className="text-xs text-ink-3">{item.label}</p>
              <p className="num mt-1 text-xl font-semibold text-ink">{item.value}</p>
              <p className="mt-1 text-xs text-ink-3">{item.hint}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <FilterBar
        fields={FILTER_FIELDS}
        value={filters}
        onChange={(next) => {
          setFilters(next);
          setPage(1);
        }}
        onReset={() => {
          setFilters({ mode: '', status: '' });
          setPage(1);
        }}
      />

      <DataTable
        columns={columns}
        data={runs.data?.items ?? []}
        rowKey={(row) => row.id}
        loading={runs.isLoading}
        error={runs.isError ? (runs.error instanceof Error ? runs.error.message : '运行记录加载失败') : null}
        onRowClick={(row) => setSelectedId(row.id)}
        emptyTitle="暂无运行记录"
        emptyDescription="在智能体助手中发起问答或办事后，全链路记录会自动出现在这里。"
        pagination={{
          page,
          pageSize,
          total: runs.data?.total ?? 0,
          onPageChange: setPage,
        }}
      />

      {/* 右侧抽屉：运行链路详情 */}
      <FormDrawer
        open={Boolean(selectedId)}
        title="运行链路详情"
        description={
          detail.data
            ? `${MODE_LABELS[detail.data.mode] ?? detail.data.mode} · ${statusLabel(detail.data.status)} · ${formatTime(detail.data.createdAt)}`
            : '正在加载运行详情…'
        }
        width="lg"
        onClose={() => setSelectedId(null)}
      >
        {detail.data && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-line bg-muted/45 p-3">
                <p className="text-xs text-ink-3">输入摘要</p>
                <p className="mt-1 text-sm text-ink">{detail.data.inputSummary ?? '—'}</p>
              </div>
              <div className="rounded-xl border border-line bg-muted/45 p-3">
                <p className="text-xs text-ink-3">模型与切流</p>
                <p className="num mt-1 text-sm text-ink">
                  {detail.data.model ?? '—'} {detail.data.failoverUsed ? '（已切备用）' : ''}
                </p>
              </div>
              <div className="rounded-xl border border-line bg-muted/45 p-3">
                <p className="text-xs text-ink-3">耗时 / Token / 工具</p>
                <p className="num mt-1 text-sm text-ink">
                  {detail.data.latencyMs}ms · {detail.data.promptTokens}→{detail.data.completionTokens} · {detail.data.toolCallCount} 次
                </p>
              </div>
            </div>

            {detail.data.errorCode && (
              <p className="rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs text-danger">
                {detail.data.errorCode}：{detail.data.errorMessage ?? '执行失败'}
              </p>
            )}

            <div className="space-y-2.5">
              <p className="text-[13px] font-semibold text-ink">执行轨迹步骤</p>
              <ol className="space-y-2">
                {(detail.data.stepsJson ?? []).map((step, index) => (
                  <li
                    key={`${step.type}-${index}`}
                    className="flex items-start gap-3 rounded-xl border border-line bg-surface p-3"
                  >
                    <span className="num mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                      {index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium text-ink">
                        {STEP_TYPE_LABELS[step.type] ?? step.type}
                      </p>
                      <p className="mt-0.5 break-words text-xs leading-5 text-ink-2">{stepSummary(step)}</p>
                      {step.at && <p className="num mt-1 text-xs text-ink-3">{formatTime(step.at)}</p>}
                    </div>
                  </li>
                ))}
                {(detail.data.stepsJson ?? []).length === 0 && (
                  <li className="text-sm text-ink-3">本次运行未记录中间步骤（直接返回模型回答）。</li>
                )}
              </ol>
            </div>
          </div>
        )}
      </FormDrawer>
    </div>
  );
}
