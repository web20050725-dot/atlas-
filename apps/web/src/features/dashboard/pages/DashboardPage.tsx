import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { EChartsOption } from 'echarts';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  ArrowUpRight,
  CalendarCheck2,
  CheckCircle2,
  ClipboardList,
  Clock3,
  Database,
  FileClock,
  FilePlus2,
  FileSpreadsheet,
  Link2,
  Package,
  Plane,
  Plus,
  Receipt,
  RefreshCw,
  Rocket,
  ShoppingCart,
  Sparkles,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { EChart, StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { agentApi } from '@/features/agent/api';
import { workspaceApi } from '@/features/workspace/api';
import { getDesignTokens } from '@/design/tokens';
import { formatCurrency } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import { getStatusMeta } from '@/config/status';
import { useSessionStore } from '@/stores/session';
import { useUiStore } from '@/stores/ui';
import { cn } from '@/lib/utils';

const ONBOARDING_DISMISSED_KEY = 'atlas.dashboard.onboarding.dismissed';

const metricIcons = {
  pending: ClipboardList,
  today: Clock3,
  done: CheckCircle2,
  records: Database,
} as const;

const metricIconTone: Record<string, string> = {
  pending: 'bg-primary/15 text-primary',
  today: 'bg-success/15 text-success',
  done: 'bg-primary/15 text-primary',
  records: 'bg-warning/15 text-warning',
};

function quickAppVisual(code: string) {
  if (/expense|payment|invoice|reimburse/.test(code)) {
    return { icon: Receipt, tone: 'bg-primary/15 text-primary' };
  }
  if (/leave|holiday|overtime/.test(code)) {
    return { icon: CalendarCheck2, tone: 'bg-success/15 text-success' };
  }
  if (/travel|trip/.test(code)) {
    return { icon: Plane, tone: 'bg-sky-500/15 text-sky-600 dark:text-sky-400' };
  }
  if (/purchase|procurement|order/.test(code)) {
    return { icon: ShoppingCart, tone: 'bg-warning/15 text-warning' };
  }
  if (/mfg|production|work_order|quality|downtime/.test(code)) {
    return { icon: Wrench, tone: 'bg-teal-500/15 text-teal-600 dark:text-teal-400' };
  }
  return { icon: FileSpreadsheet, tone: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400' };
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const theme = useUiStore((state) => state.theme);
  const tokens = useMemo(() => getDesignTokens(theme), [theme]);
  const isConfigAdmin = Boolean(user?.isConfigAdmin);
  const [guideDismissed, setGuideDismissed] = useState(
    () => globalThis.localStorage?.getItem(ONBOARDING_DISMISSED_KEY) === '1',
  );
  const dashboard = useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: workspaceApi.dashboard,
  });
  const availableApps = useQuery({
    queryKey: queryKeys.workspace.objects,
    queryFn: workspaceApi.availableObjects,
  });
  const guideMap = useQuery({
    queryKey: queryKeys.agent.guide,
    queryFn: agentApi.guideMap,
    enabled: isConfigAdmin,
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
      color: [tokens.color.primary, tokens.color.success],
      tooltip: {
        trigger: 'axis',
        backgroundColor: tokens.color.surface,
        borderColor: tokens.color.line,
        textStyle: { color: tokens.color.ink },
      },
      legend: { top: 0, textStyle: { color: tokens.color.ink2 } },
      grid: { left: 8, right: 8, bottom: 0, top: 32, containLabel: true },
      xAxis: {
        type: 'category',
        data: dashboard.data?.weekly.labels ?? [],
        axisLine: { lineStyle: { color: tokens.color.line } },
        axisLabel: { color: tokens.color.ink3 },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: tokens.color.line } },
        axisLabel: { color: tokens.color.ink3 },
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
    [dashboard.data, tokens],
  );

  const categoryOption = useMemo<EChartsOption>(
    () => ({
      color: [
        tokens.color.primary,
        tokens.color.success,
        tokens.color.warning,
        tokens.color.ink3,
      ],
      tooltip: {
        trigger: 'item',
        backgroundColor: tokens.color.surface,
        borderColor: tokens.color.line,
        textStyle: { color: tokens.color.ink },
      },
      legend: { bottom: 0, textStyle: { color: tokens.color.ink2 } },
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
    [dashboard.data, tokens],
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
  const guideModules = guideMap.data?.modules ?? [];
  const allGuideDone =
    guideModules.length > 0 && guideModules.every((item) => item.percent >= 100);
  const showAdminWizard = isConfigAdmin && !guideDismissed && !allGuideDone;

  const dismissWizard = () => {
    setGuideDismissed(true);
    globalThis.localStorage?.setItem(ONBOARDING_DISMISSED_KEY, '1');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="工作台"
        description="发起申请、查看进度、处理待办与业务动态集中在这里。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => navigate('/workspace/apply')}>
              <FilePlus2 className="h-4 w-4" /> 发起申请
            </Button>
            <Button variant="outline" onClick={() => navigate('/workspace/applications')}>
              <FileClock className="h-4 w-4" /> 我的申请
            </Button>
            <Button variant="outline" onClick={() => void dashboard.refetch()}>
              <RefreshCw className="h-4 w-4" /> 刷新
            </Button>
          </div>
        }
      />

      {showAdminWizard ? (
        <Card className="border-primary/30 bg-primary/5">
          <CardHeader className="flex-row items-start justify-between space-y-0 pb-3">
            <div className="flex items-start gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-primary text-primary-foreground">
                <Rocket className="h-4 w-4" />
              </span>
              <div>
                <CardTitle className="text-base">首次使用？3 步快速把公司用起来</CardTitle>
                <CardDescription className="mt-0.5 text-xs">
                  不用挨个研究复杂菜单，按顺序完成下面 3 步，10 分钟内即可发出第一张业务单据。
                </CardDescription>
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              aria-label="收起新手向导"
              onClick={dismissWizard}
              className="h-7 px-2 text-ink-3 hover:text-ink"
            >
              <X className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent>
            <div className="grid gap-3 md:grid-cols-3">
              <Link
                to="/studio/chat"
                className="group rounded-control border border-line bg-surface p-3.5 transition hover:border-primary/50"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                  <Sparkles className="h-3.5 w-3.5" /> 第 1 步 · 3 问搭好公司框架
                </div>
                <p className="mt-1.5 text-xs leading-5 text-ink-2">
                  在配置对话里说出行业、部门/车间和想管好的事，系统自动生成组织与审批流。
                </p>
              </Link>
              <Link
                to="/templates"
                className="group rounded-control border border-line bg-surface p-3.5 transition hover:border-primary/50"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                  <Package className="h-3.5 w-3.5" /> 第 2 步 · 开启常用功能包
                </div>
                <p className="mt-1.5 text-xs leading-5 text-ink-2">
                  按需开启财务报销、生产报工、库存、CRM 或考勤模块，所有改动随时可撤回。
                </p>
              </Link>
              <Link
                to="/workspace/apply"
                className="group rounded-control border border-line bg-surface p-3.5 transition hover:border-primary/50"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                  <FilePlus2 className="h-3.5 w-3.5" /> 第 3 步 · 试着发第一张单
                </div>
                <p className="mt-1.5 text-xs leading-5 text-ink-2">
                  直接进入「发起申请」提交一张报销或请假单，体验完整的审批流转与进度查看。
                </p>
              </Link>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
          <div>
            <CardTitle>常用业务应用</CardTitle>
            <CardDescription className="text-xs">点击直达单据填报，无需在菜单里层层查找</CardDescription>
          </div>
          <Link to="/workspace/apply" className="text-xs font-medium text-primary hover:underline">
            查看全部应用
          </Link>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {(availableApps.data ?? [])
              .filter((app) => app.canCreate)
              .slice(0, 5)
              .map((app) => {
                const { icon: AppIcon, tone } = quickAppVisual(app.code);
                return (
                  <Link
                    key={app.code}
                    to={`/workspace/apply?object=${encodeURIComponent(app.code)}`}
                    className="group flex items-center gap-3 rounded-control border border-line bg-canvas/60 px-3 py-3 transition-colors hover:border-primary/40 hover:bg-surface"
                  >
                    <span
                      className={cn(
                        'grid h-9 w-9 shrink-0 place-items-center rounded-control transition-transform group-hover:scale-105',
                        tone,
                      )}
                    >
                      <AppIcon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink">{app.name}</p>
                      <p className="truncate text-[11px] text-ink-3">{app.groupName}</p>
                    </div>
                  </Link>
                );
              })}
            <Link
              to="/workspace/apply"
              className="group flex items-center gap-3 rounded-control border border-dashed border-line bg-canvas/40 px-3 py-3 transition-colors hover:border-primary/40 hover:bg-surface"
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-muted text-ink-2 group-hover:text-primary">
                <Plus className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-ink">全部应用</p>
                <p className="truncate text-[11px] text-ink-3">发起各类申请</p>
              </div>
            </Link>
          </div>
        </CardContent>
      </Card>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {data.metrics.map((metric) => {
          const Icon = metricIcons[metric.key as keyof typeof metricIcons] ?? Users;
          const iconTone = metricIconTone[metric.key] ?? 'bg-muted text-ink-2';
          return (
            <Card key={metric.key}>
              <CardHeader className="flex-row items-start justify-between space-y-0">
                <div>
                  <CardDescription>{metric.label}</CardDescription>
                  <CardTitle className="mt-2 text-3xl num">{metric.value}</CardTitle>
                </div>
                <span className={cn('grid h-10 w-10 place-items-center rounded-control', iconTone)}>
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
            {data.todos.length === 0 ? (
              <div className="rounded-control border border-dashed border-line py-10 text-center text-xs text-ink-3">
                当前暂无待审批事项，一切运转顺畅。
              </div>
            ) : null}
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
