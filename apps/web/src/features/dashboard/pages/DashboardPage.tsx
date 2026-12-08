import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { EChartsOption } from 'echarts';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import {
  ArrowUpRight,
  CheckCircle2,
  ClipboardList,
  Clock3,
  Database,
  Link2,
  RefreshCw,
  Users,
} from 'lucide-react';
import { EChart, StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { workspaceApi } from '@/features/workspace/api';
import { designTokens } from '@/design/tokens';
import { formatCurrency } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import { getStatusMeta } from '@/config/status';
import { cn } from '@/lib/utils';

const metricIcons = {
  pending: ClipboardList,
  today: Clock3,
  done: CheckCircle2,
  records: Database,
} as const;

export default function DashboardPage() {
  const queryClient = useQueryClient();
  const dashboard = useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: workspaceApi.dashboard,
  });

  const binding = useMutation({
    mutationFn: workspaceApi.bindChannel,
    onSuccess: () => {
      toast.success('微信通道已绑定，待办与提醒可推送到微信');
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
    onError: (error) => toast.error(error.message),
  });

  const trendOption = useMemo<EChartsOption>(
    () => ({
      color: [designTokens.color.primary, designTokens.color.success],
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: designTokens.color.ink2 } },
      grid: { left: 8, right: 8, bottom: 0, top: 32, containLabel: true },
      xAxis: {
        type: 'category',
        data: dashboard.data?.weekly.labels ?? [],
        axisLine: { lineStyle: { color: designTokens.color.line } },
        axisLabel: { color: designTokens.color.ink3 },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: designTokens.color.line } },
        axisLabel: { color: designTokens.color.ink3 },
      },
      series: [
        {
          name: '提交',
          type: 'bar',
          barMaxWidth: 18,
          itemStyle: { borderRadius: [4, 4, 0, 0] },
          data: dashboard.data?.weekly.submitted ?? [],
        },
        {
          name: '通过',
          type: 'line',
          smooth: true,
          symbolSize: 6,
          data: dashboard.data?.weekly.approved ?? [],
        },
      ],
    }),
    [dashboard.data],
  );

  const categoryOption = useMemo<EChartsOption>(
    () => ({
      color: [
        designTokens.color.primary,
        designTokens.color.success,
        designTokens.color.warning,
        designTokens.color.ink3,
      ],
      tooltip: { trigger: 'item' },
      legend: { bottom: 0, textStyle: { color: designTokens.color.ink2 } },
      series: [
        {
          type: 'pie',
          radius: ['48%', '72%'],
          center: ['50%', '44%'],
          label: { show: false },
          data: dashboard.data?.categories ?? [],
        },
      ],
    }),
    [dashboard.data],
  );

  if (dashboard.isLoading) {
    return (
      <div className="space-y-6">
        <PageHeader title="工作台" description="正在加载今日待办与业务动态…" />
        <div className="grid gap-4 md:grid-cols-4">
          {[0, 1, 2, 3].map((item) => (
            <div
              key={item}
              className="h-32 animate-pulse rounded-card border border-line bg-surface"
            />
          ))}
        </div>
      </div>
    );
  }

  if (dashboard.isError || !dashboard.data) {
    return (
      <div className="space-y-6">
        <PageHeader title="工作台" description="工作台数据加载失败" />
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <p className="text-sm text-danger">
              {dashboard.error instanceof Error ? dashboard.error.message : '请稍后重试'}
            </p>
            <Button variant="outline" onClick={() => void dashboard.refetch()}>
              <RefreshCw className="h-4 w-4" /> 重新加载
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const data = dashboard.data;

  return (
    <div className="space-y-6">
      <PageHeader
        title="工作台"
        description="待办、业务动态与关键指标集中在这里；所有卡片都来自真实接口或本地 MSW。"
        actions={
          <Button variant="outline" onClick={() => void dashboard.refetch()}>
            <RefreshCw className="h-4 w-4" /> 刷新
          </Button>
        }
      />

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {data.metrics.map((metric) => {
          const Icon = metricIcons[metric.key as keyof typeof metricIcons] ?? Users;
          return (
            <Card key={metric.key}>
              <CardHeader className="flex-row items-start justify-between space-y-0">
                <div>
                  <CardDescription>{metric.label}</CardDescription>
                  <CardTitle className="mt-2 text-3xl num">{metric.value}</CardTitle>
                </div>
                <span className="grid h-10 w-10 place-items-center rounded-control bg-muted text-ink-2">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
              </CardHeader>
              <CardContent className="flex items-center justify-between text-xs">
                <span className="text-ink-3">{metric.hint}</span>
                <span className="inline-flex items-center gap-1 text-success">
                  <ArrowUpRight className="h-3.5 w-3.5" /> {metric.trend}%
                </span>
              </CardContent>
            </Card>
          );
        })}
      </section>

      <div className="grid gap-4 xl:grid-cols-[1.5fr_0.9fr]">
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle>本周流程吞吐</CardTitle>
              <CardDescription>提交与通过数量按天统计</CardDescription>
            </div>
            <StatusTag label="近 7 天" tone="info" />
          </CardHeader>
          <CardContent>
            <EChart option={trendOption} height={280} ariaLabel="本周流程提交与通过趋势" />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>业务类型分布</CardTitle>
            <CardDescription>本周新增记录按对象统计</CardDescription>
          </CardHeader>
          <CardContent>
            <EChart option={categoryOption} height={280} ariaLabel="业务类型分布饼图" />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.4fr_0.8fr]">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>待我审批</CardTitle>
              <CardDescription>点击行进入详情，支持通过 / 驳回</CardDescription>
            </div>
            <Link to="/flow/tasks" className="text-xs font-medium text-primary hover:underline">
              查看全部
            </Link>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.todos.map((task) => (
              <Link
                key={task.id}
                to={`/flow/tasks/${task.id}`}
                className="flex items-center gap-3 rounded-control border border-line p-3 transition-colors hover:bg-muted/60"
              >
                <span
                  className={cn(
                    'h-2 w-2 shrink-0 rounded-full',
                    task.urgency === 'urgent' ? 'bg-danger' : 'bg-primary',
                  )}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">{task.title}</p>
                  <p className="mt-1 truncate text-xs text-ink-3">
                    {task.code} · {task.applicantName} · {task.orgUnitName}
                  </p>
                </div>
                <div className="hidden text-right sm:block">
                  {task.amount !== undefined ? (
                    <p className="text-sm font-medium text-ink num">
                      {formatCurrency(task.amount)}
                    </p>
                  ) : null}
                  <p className="mt-1 text-xs text-ink-3">{task.currentNode}</p>
                </div>
                <StatusTag {...getStatusMeta(task.status)} />
              </Link>
            ))}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-start justify-between space-y-0">
              <div>
                <CardTitle>微信通道</CardTitle>
                <CardDescription>OpenClaw 扫码绑定后接收待办提醒</CardDescription>
              </div>
              <Link2 className="h-5 w-5 text-ink-3" aria-hidden="true" />
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between rounded-control bg-muted px-3 py-2 text-sm">
                <span className="text-ink-2">绑定状态</span>
                <span className={data.channelBinding.bound ? 'text-success' : 'text-warning'}>
                  {data.channelBinding.bound ? `已绑定 · ${data.channelBinding.channel}` : '未绑定'}
                </span>
              </div>
              {data.channelBinding.boundAt ? (
                <p className="text-xs text-ink-3">绑定时间：{data.channelBinding.boundAt}</p>
              ) : null}
              <Button
                className="w-full"
                variant={data.channelBinding.bound ? 'outline' : 'primary'}
                disabled={binding.isPending}
                onClick={() => binding.mutate()}
              >
                {binding.isPending
                  ? '正在绑定…'
                  : data.channelBinding.bound
                    ? '重新绑定微信'
                    : '扫码绑定微信'}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>最新动态</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {data.activities.map((activity) => (
                <div key={activity.id} className="flex gap-3">
                  <span
                    className={cn(
                      'mt-1 h-2 w-2 shrink-0 rounded-full',
                      activity.tone === 'success'
                        ? 'bg-success'
                        : activity.tone === 'warning'
                          ? 'bg-warning'
                          : 'bg-primary',
                    )}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-sm text-ink">{activity.title}</p>
                    <p className="mt-0.5 truncate text-xs text-ink-3">
                      {activity.description} · {activity.actor} · {activity.at}
                    </p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
