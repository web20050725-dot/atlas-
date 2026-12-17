import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, RefreshCw, Workflow } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { agentApi, type AgentRunStep } from '@/features/agent/api';
import { queryKeys } from '@/lib/query';

const MODE_LABELS: Record<string, string> = {
  qa: '知识问答',
  action: '对话办事',
  config: '配置助手',
  guest: '访客客服',
};

function statusTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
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

export default function AgentOpsPage() {
  const [mode, setMode] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pageSize = 20;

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
  const totalPages = Math.max(1, Math.ceil((runs.data?.total ?? 0) / pageSize));

  return (
    <div className="space-y-5">
      <PageHeader
        title="运行观测台"
        description="Agent 每次运行的主备模型尝试、切流、工具轮次、耗时与 Token 全链路追踪（仅配置管理员可见）。"
        actions={
          <Button variant="outline" onClick={() => void runs.refetch()}>
            <RefreshCw className="h-4 w-4" /> 刷新
          </Button>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {[
          { label: '总运行', value: summary?.total ?? 0, hint: '当前筛选范围' },
          { label: '成功 / 降级', value: `${summary?.succeeded ?? 0} / ${summary?.degraded ?? 0}`, hint: `失败 ${summary?.failed ?? 0}` },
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
              <p className="mt-1 text-xl font-semibold text-ink num">{item.value}</p>
              <p className="mt-1 text-[11px] text-ink-3">{item.hint}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Activity className="h-4 w-4" /> 运行记录
            </CardTitle>
            <CardDescription>每条记录对应一次会话请求；失败与降级也完整记录。</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              aria-label="按模式筛选"
              value={mode}
              onChange={(event) => {
                setMode(event.target.value);
                setPage(1);
              }}
              className="h-8 rounded-control border border-line bg-surface px-2 text-xs text-ink"
            >
              <option value="">全部模式</option>
              {Object.entries(MODE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label="按状态筛选"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
              }}
              className="h-8 rounded-control border border-line bg-surface px-2 text-xs text-ink"
            >
              <option value="">全部状态</option>
              <option value="succeeded">成功</option>
              <option value="degraded">降级</option>
              <option value="failed">失败</option>
            </select>
          </div>
        </CardHeader>
        <CardContent>
          {runs.isError && (
            <div className="flex items-center gap-2 rounded-control border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger">
              <AlertTriangle className="h-3.5 w-3.5" />
              {runs.error instanceof Error ? runs.error.message : '运行记录加载失败'}
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-left text-xs">
              <thead className="text-ink-3">
                <tr className="border-b border-line">
                  <th className="py-2 pr-3 font-medium">时间</th>
                  <th className="py-2 pr-3 font-medium">模式</th>
                  <th className="py-2 pr-3 font-medium">状态</th>
                  <th className="py-2 pr-3 font-medium">模型</th>
                  <th className="py-2 pr-3 font-medium">切流</th>
                  <th className="py-2 pr-3 font-medium">工具</th>
                  <th className="py-2 pr-3 font-medium">Token</th>
                  <th className="py-2 pr-3 font-medium">耗时</th>
                  <th className="py-2 pr-3 font-medium">输入摘要</th>
                  <th className="py-2 font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {(runs.data?.items ?? []).map((run) => (
                  <tr key={run.id} className="border-b border-line/60 last:border-0">
                    <td className="whitespace-nowrap py-2 pr-3 text-ink-2">{formatTime(run.createdAt)}</td>
                    <td className="py-2 pr-3 text-ink">{MODE_LABELS[run.mode] ?? run.mode}</td>
                    <td className="py-2 pr-3">
                      <StatusTag label={statusLabel(run.status)} tone={statusTone(run.status)} />
                    </td>
                    <td className="max-w-[160px] truncate py-2 pr-3 text-ink-2">{run.model ?? '—'}</td>
                    <td className="py-2 pr-3">
                      {run.failoverUsed ? <StatusTag label="已切流" tone="warning" /> : <span className="text-ink-3">—</span>}
                    </td>
                    <td className="py-2 pr-3 text-ink-2">{run.toolCallCount}</td>
                    <td className="whitespace-nowrap py-2 pr-3 text-ink-2">
                      {run.promptTokens}/{run.completionTokens}
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3 text-ink-2">{run.latencyMs}ms</td>
                    <td className="max-w-[200px] truncate py-2 pr-3 text-ink-2" title={run.inputSummary ?? ''}>
                      {run.inputSummary ?? '—'}
                    </td>
                    <td className="py-2">
                      <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setSelectedId(run.id)}>
                        详情
                      </Button>
                    </td>
                  </tr>
                ))}
                {(runs.data?.items ?? []).length === 0 && !runs.isLoading && (
                  <tr>
                    <td colSpan={10} className="py-8 text-center text-ink-3">
                      暂无运行记录；在智能体中发起一次问答或办事后会出现在这里。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-ink-3">
            <span>共 {runs.data?.total ?? 0} 条 · 第 {page}/{totalPages} 页</span>
            <div className="flex items-center gap-1.5">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>
                上一页
              </Button>
              <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)}>
                下一页
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {selectedId && (
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-2 space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Workflow className="h-4 w-4" /> 运行链路详情
              </CardTitle>
              <CardDescription>
                {detail.data
                  ? `${MODE_LABELS[detail.data.mode] ?? detail.data.mode} · ${statusLabel(detail.data.status)} · ${formatTime(detail.data.createdAt)}`
                  : '正在加载运行详情…'}
              </CardDescription>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setSelectedId(null)}>
              关闭
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {detail.data && (
              <>
                <div className="grid gap-2 text-xs sm:grid-cols-3">
                  <div className="rounded-control bg-muted/50 px-3 py-2">
                    <p className="text-ink-3">输入摘要</p>
                    <p className="mt-0.5 text-ink">{detail.data.inputSummary ?? '—'}</p>
                  </div>
                  <div className="rounded-control bg-muted/50 px-3 py-2">
                    <p className="text-ink-3">模型 / 切流</p>
                    <p className="mt-0.5 text-ink">
                      {detail.data.model ?? '—'} {detail.data.failoverUsed ? '（已切换备用模型）' : ''}
                    </p>
                  </div>
                  <div className="rounded-control bg-muted/50 px-3 py-2">
                    <p className="text-ink-3">耗时 / Token / 工具轮次</p>
                    <p className="mt-0.5 text-ink">
                      {detail.data.latencyMs}ms · {detail.data.promptTokens}→{detail.data.completionTokens} · {detail.data.toolCallCount} 次
                    </p>
                  </div>
                </div>
                {detail.data.errorCode && (
                  <p className="rounded-control border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger">
                    {detail.data.errorCode}：{detail.data.errorMessage ?? '执行失败'}
                  </p>
                )}
                <ol className="space-y-2">
                  {(detail.data.stepsJson ?? []).map((step, index) => (
                    <li key={`${step.type}-${index}`} className="flex items-start gap-2 rounded-control border border-line px-3 py-2 text-xs">
                      <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-primary/10 text-[10px] font-semibold text-primary">
                        {index + 1}
                      </span>
                      <div className="min-w-0">
                        <p className="font-medium text-ink">{step.type}</p>
                        <p className="mt-0.5 break-words text-ink-2">{stepSummary(step)}</p>
                        {step.at && <p className="mt-0.5 text-[10px] text-ink-3">{formatTime(step.at)}</p>}
                      </div>
                    </li>
                  ))}
                  {(detail.data.stepsJson ?? []).length === 0 && (
                    <li className="text-xs text-ink-3">本次运行没有记录步骤（可能尚未完成或只做了直接回复）。</li>
                  )}
                </ol>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}