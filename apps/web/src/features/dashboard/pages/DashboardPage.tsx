import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  CalendarCheck2,
  FileSpreadsheet,
  LayoutGrid,
  Link2,
  Package,
  Plane,
  Plus,
  Receipt,
  RefreshCw,
  Rocket,
  ShoppingBag,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { agentApi } from '@/features/agent/api';
import { workspaceApi } from '@/features/workspace/api';
import { formatCurrency } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import { getStatusMeta } from '@/config/status';
import { useSessionStore } from '@/stores/session';
import type { TodoTask } from '@/types/domain';
import { cn } from '@/lib/utils';

const ONBOARDING_DISMISSED_KEY = 'atlas.dashboard.onboarding.dismissed';

type ApprovalFilter = 'all' | 'reimburse' | 'leave' | 'purchase' | 'other';

function quickAppIcon(code: string) {
  if (/expense|payment|invoice|reimburse/.test(code)) return Receipt;
  if (/leave|holiday|overtime/.test(code)) return CalendarCheck2;
  if (/travel|trip/.test(code)) return Plane;
  if (/purchase|procurement|order/.test(code)) return ShoppingBag;
  if (/mfg|production|work_order|quality|downtime/.test(code)) return Wrench;
  return FileSpreadsheet;
}

function classifyTodoCategory(task: TodoTask): Exclude<ApprovalFilter, 'all'> {
  const source = `${task.objectCode} ${task.code} ${task.title}`.toLowerCase();
  if (/expense|reimburse|payment|invoice|bx-|报销|费用/.test(source)) return 'reimburse';
  if (/leave|holiday|overtime|qj-|请假|年假|休假/.test(source)) return 'leave';
  if (/purchase|procurement|cg-|采购/.test(source)) return 'purchase';
  return 'other';
}

const kpiDotClasses = [
  'bg-ink dark:bg-primary',
  'bg-ink-2 dark:bg-success',
  'bg-ink-3 dark:bg-primary/70',
  'bg-[#B0B5BD] dark:bg-warning',
];

const barOpacityClasses = [
  'bg-primary/[0.18] hover:bg-primary/[0.32] dark:bg-primary/25 dark:hover:bg-primary/40',
  'bg-primary/[0.25] hover:bg-primary/[0.40] dark:bg-primary/35 dark:hover:bg-primary/50',
  'bg-primary/[0.16] hover:bg-primary/[0.30] dark:bg-primary/20 dark:hover:bg-primary/35',
  'bg-primary/[0.35] hover:bg-primary/[0.50] dark:bg-primary/45 dark:hover:bg-primary/60',
  'bg-primary/[0.28] hover:bg-primary/[0.45] dark:bg-primary/35 dark:hover:bg-primary/55',
  'bg-primary/[0.45] hover:bg-primary/[0.65] dark:bg-primary/60 dark:hover:bg-primary/75',
];

export default function DashboardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const isConfigAdmin = Boolean(user?.isConfigAdmin);
  const [guideDismissed, setGuideDismissed] = useState(
    () => globalThis.localStorage?.getItem(ONBOARDING_DISMISSED_KEY) === '1',
  );
  const [approvalFilter, setApprovalFilter] = useState<ApprovalFilter>('all');
  const [hoveredBarIndex, setHoveredBarIndex] = useState<number | null>(null);
  const [approvingTaskId, setApprovingTaskId] = useState<string | null>(null);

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

  const quickApprove = useMutation({
    mutationFn: (taskId: string) => {
      setApprovingTaskId(taskId);
      return workspaceApi.act(taskId, { action: 'approve', comment: '工作台快速通过' });
    },
    onSuccess: () => {
      toast.success('已快速审批通过');
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: queryKeys.tasks() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => setApprovingTaskId(null),
  });

  const todos = useMemo(() => dashboard.data?.todos ?? [], [dashboard.data?.todos]);

  const filterTabs = useMemo(() => {
    const counts = { reimburse: 0, leave: 0, purchase: 0, other: 0 };
    for (const task of todos) {
      counts[classifyTodoCategory(task)] += 1;
    }
    const tabs: Array<{ key: ApprovalFilter; label: string }> = [
      { key: 'all', label: `全部 ${todos.length}` },
      { key: 'reimburse', label: '报销' },
      { key: 'leave', label: '请假' },
      { key: 'purchase', label: '采购' },
    ];
    if (counts.other > 0) {
      tabs.push({ key: 'other', label: '其他' });
    }
    return tabs;
  }, [todos]);

  const filteredTodos = useMemo(() => {
    if (approvalFilter === 'all') return todos;
    return todos.filter((task) => classifyTodoCategory(task) === approvalFilter);
  }, [todos, approvalFilter]);

  const weeklyBars = useMemo(() => {
    const labels = dashboard.data?.weekly.labels ?? [];
    const submitted = dashboard.data?.weekly.submitted ?? [];
    const approved = dashboard.data?.weekly.approved ?? [];
    const maxVal = Math.max(1, ...submitted, ...approved);
    const total = submitted.reduce((sum, n) => sum + n, 0);
    const avg = submitted.length > 0 ? (total / submitted.length).toFixed(1) : '0.0';
    return {
      avg,
      items: labels.map((label, idx) => {
        const sub = submitted[idx] ?? 0;
        const app = approved[idx] ?? 0;
        const pct = sub > 0 ? Math.max(18, Math.round((sub / maxVal) * 94)) : 10;
        return {
          label: idx === labels.length - 1 ? '今日' : label,
          rawLabel: label,
          submitted: sub,
          approved: app,
          heightPct: pct,
          isToday: idx === labels.length - 1,
        };
      }),
    };
  }, [dashboard.data?.weekly]);

  if (dashboard.isLoading) {
    return (
      <div className="space-y-5">
        <PageHeader title="工作台" description="正在加载今日待办与业务动态…" />
        <div className="h-28 animate-pulse rounded-card border border-line bg-surface/60" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((item) => (
            <div
              key={item}
              className="h-24 animate-pulse rounded-card border border-line bg-surface/60"
            />
          ))}
        </div>
      </div>
    );
  }

  if (dashboard.isError || !dashboard.data) {
    return (
      <div className="space-y-5">
        <PageHeader title="工作台" description="工作台数据加载失败" />
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <p className="text-sm text-danger">
              {dashboard.error instanceof Error ? dashboard.error.message : '请稍后重试'}
            </p>
            <Button variant="outline" className="rounded-full" onClick={() => void dashboard.refetch()}>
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

  const handleQuickApprove = (task: TodoTask) => {
    if (task.requiredFields && task.requiredFields.length > 0) {
      toast.info('该节点需补充审批字段，已为您打开详情页');
      navigate(`/flow/tasks/${task.id}`);
      return;
    }
    quickApprove.mutate(task.id);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="工作台"
        description="发起申请、处理待办与业务动态集中在这里"
        actions={
          <>
            <Button
              variant="outline"
              size="md"
              className="h-9 w-9 rounded-full px-0"
              onClick={() => void dashboard.refetch()}
              aria-label="刷新工作台"
              title="刷新工作台"
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5', dashboard.isFetching && 'animate-spin')}
                aria-hidden="true"
              />
            </Button>
            <Button
              variant="outline"
              className="rounded-full px-4"
              onClick={() => navigate('/workspace/applications')}
            >
              我的申请
            </Button>
            <Button
              variant="primary"
              className="rounded-full px-4"
              onClick={() => navigate('/workspace/apply')}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              发起申请
            </Button>
          </>
        }
      />

      {showAdminWizard ? (
        <Card className="px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] bg-primary text-primary-foreground shadow-sm">
                <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <span className="text-[13px] font-semibold tracking-tight text-ink">
                首次使用？3 步快速启用
              </span>
              <span className="hidden text-xs text-ink-3 xl:inline">
                10 分钟内发出第一张业务单据
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/studio/chat"
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-line/80 bg-white/70 px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-primary/30 hover:bg-white dark:bg-muted/80 dark:hover:border-primary/50 dark:hover:bg-muted"
              >
                <Sparkles className="h-3.5 w-3.5 text-ink-2 dark:text-primary" aria-hidden="true" />
                1. 搭公司框架
              </Link>
              <Link
                to="/templates"
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-line/80 bg-white/70 px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-primary/30 hover:bg-white dark:bg-muted/80 dark:hover:border-primary/50 dark:hover:bg-muted"
              >
                <Package className="h-3.5 w-3.5 text-ink-2 dark:text-primary" aria-hidden="true" />
                2. 开行业功能包
              </Link>
              <Link
                to="/workspace/apply"
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-line/80 bg-white/70 px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-primary/30 hover:bg-white dark:bg-muted/80 dark:hover:border-primary/50 dark:hover:bg-muted"
              >
                <Plus className="h-3.5 w-3.5 text-ink-2 dark:text-primary" aria-hidden="true" />
                3. 发第一张单
              </Link>
              <Button
                variant="ghost"
                size="sm"
                aria-label="收起新手向导"
                onClick={dismissWizard}
                className="h-7 w-7 rounded-[6px] px-0 text-ink-3 hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </Card>
      ) : null}

      {/* Row 1: 常用业务应用 */}
      <Card>
        <div className="p-5">
          <div className="mb-3.5 flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight text-ink">常用业务应用</h2>
            <span className="text-xs text-ink-3">点击快速发起对应流程</span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {(availableApps.data ?? [])
              .filter((app) => app.canCreate)
              .slice(0, 5)
              .map((app) => {
                const AppIcon = quickAppIcon(app.code);
                return (
                  <Link
                    key={app.code}
                    to={`/workspace/apply?object=${encodeURIComponent(app.code)}`}
                    className="atlas-frosted-subcard group flex items-center gap-3 rounded-2xl p-3.5"
                  >
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/80 bg-primary/[0.06] text-ink transition-colors group-hover:bg-primary group-hover:text-primary-foreground dark:border-line dark:bg-white/[0.08] dark:text-ink dark:group-hover:bg-primary dark:group-hover:text-white">
                      <AppIcon className="h-[18px] w-[18px]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-ink">{app.name}</p>
                      <p className="truncate text-xs text-ink-3">{app.groupName}</p>
                    </div>
                  </Link>
                );
              })}
            <Link
              to="/workspace/apply"
              className="atlas-frosted-subcard group flex items-center gap-3 rounded-2xl p-3.5"
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/80 bg-primary/[0.06] text-ink transition-colors group-hover:bg-primary group-hover:text-primary-foreground dark:border-line dark:bg-white/[0.08] dark:text-ink dark:group-hover:bg-primary dark:group-hover:text-white">
                <LayoutGrid className="h-[18px] w-[18px]" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold text-ink">全部应用</p>
                <p className="truncate text-xs text-ink-3">发起各类申请</p>
              </div>
            </Link>
          </div>
        </div>
      </Card>

      {/* Row 2: 4 张极简磨砂 KPI 卡片（支持点击下钻） */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {data.metrics.map((metric, idx) => {
          const targetPath = /发起|申请/.test(metric.label)
            ? '/workspace/applications'
            : '/flow/tasks';
          return (
            <button
              key={metric.key}
              type="button"
              onClick={() => navigate(targetPath)}
              className="text-left"
            >
              <Card className="flex h-full flex-col justify-between px-5 py-4 transition-all hover:border-primary/20 dark:hover:border-primary/40">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-medium text-ink-2">{metric.label}</span>
                  <span
                    className={cn(
                      'h-2 w-2 shrink-0 rounded-full',
                      kpiDotClasses[idx % kpiDotClasses.length],
                    )}
                    aria-hidden="true"
                  />
                </div>
                <div className="mt-3 flex items-baseline justify-between gap-2">
                  <span className="num shrink-0 text-[28px] font-semibold leading-none tracking-tight text-ink">
                    {metric.value}
                  </span>
                  <span
                    title={metric.hint || `较前期 +${metric.trend}%`}
                    className="num min-w-0 truncate whitespace-nowrap rounded-full border border-white/70 bg-primary/[0.06] px-2.5 py-0.5 text-xs text-ink-2 dark:border-line dark:bg-muted"
                  >
                    {metric.hint || `较前期 +${metric.trend}%`}
                  </span>
                </div>
              </Card>
            </button>
          );
        })}
      </section>

      {/* Row 3: Two-Column Frosted Content Grid (Left 64% + Right 36%) */}
      <section className="grid grid-cols-12 items-start gap-4">
        {/* Left Column: 待我审批 */}
        <Card className="col-span-12 p-5 lg:col-span-8">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h2 className="text-[15px] font-semibold tracking-tight text-ink">待我审批</h2>
              <Link
                to="/flow/tasks"
                className="text-xs text-ink-2 transition-colors hover:text-ink"
              >
                查看全部
              </Link>
            </div>

            <div
              className="inline-flex flex-wrap items-center rounded-full border border-white/70 bg-primary/[0.05] p-1 dark:border-line dark:bg-muted"
              role="tablist"
              aria-label="审批分类筛选"
            >
              {filterTabs.map((tab) => {
                const active = approvalFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setApprovalFilter(tab.key)}
                    className={cn(
                      'shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs transition-all',
                      active
                        ? 'bg-white/90 font-semibold text-ink shadow-sm dark:bg-surface dark:text-ink'
                        : 'font-medium text-ink-2 hover:text-ink',
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="overflow-x-auto">
            {filteredTodos.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-line py-12 text-center text-xs text-ink-3">
                {todos.length === 0
                  ? '当前暂无待审批事项，一切运转顺畅。'
                  : '当前分类下暂无待审批事项，可切换到「全部」查看。'}
              </div>
            ) : (
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-primary/[0.08] text-xs font-medium text-ink-2 dark:border-line">
                    <th className="pb-2.5 pr-3 font-medium">申请事项</th>
                    <th className="pb-2.5 pr-3 font-medium">申请人</th>
                    <th className="pb-2.5 pr-3 font-medium">状态</th>
                    <th className="pb-2.5 pr-3 text-right font-medium">金额 / 节点</th>
                    <th className="pb-2.5 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-primary/[0.06] text-[13px] dark:divide-line/70">
                  {filteredTodos.map((task) => {
                    const isUrgent = task.urgency === 'urgent';
                    const statusMeta =
                      task.status === 'PENDING'
                        ? isUrgent
                          ? { label: '加急待审', tone: 'warning' as const }
                          : { label: '待审批', tone: 'neutral' as const }
                        : getStatusMeta(task.status);
                    const isRowApproving = approvingTaskId === task.id;
                    return (
                      <tr
                        key={task.id}
                        className="transition-colors hover:bg-white/45 dark:hover:bg-muted/40"
                      >
                        <td className="py-3.5 pr-3">
                          <Link
                            to={`/flow/tasks/${task.id}`}
                            className="block font-medium text-ink hover:underline"
                          >
                            {task.title}
                          </Link>
                          <div className="num mt-0.5 text-xs text-ink-3">{task.code}</div>
                        </td>
                        <td className="whitespace-nowrap py-3.5 pr-3 text-ink-2">
                          {task.applicantName} · {task.orgUnitName}
                        </td>
                        <td className="whitespace-nowrap py-3.5 pr-3">
                          <StatusTag label={statusMeta.label} tone={statusMeta.tone} />
                        </td>
                        <td className="whitespace-nowrap py-3.5 pr-3 text-right">
                          {task.amount !== undefined ? (
                            <span className="num font-medium text-ink">
                              {formatCurrency(task.amount)}
                            </span>
                          ) : (
                            <span className="text-xs text-ink-2">{task.currentNode}</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap py-3.5 text-right">
                          <button
                            type="button"
                            disabled={isRowApproving}
                            onClick={() => handleQuickApprove(task)}
                            className="mr-3 text-[13px] font-semibold text-ink hover:underline disabled:opacity-40 dark:text-primary"
                          >
                            {isRowApproving ? '处理中…' : '通过'}
                          </button>
                          <Link
                            to={`/flow/tasks/${task.id}`}
                            className="text-[13px] font-medium text-ink-2 transition-colors hover:text-ink"
                          >
                            查看
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </Card>

        {/* Right Column: 近 7 日审批趋势 + 最近动态 */}
        <div className="col-span-12 space-y-4 lg:col-span-4">
          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight text-ink">近 7 日审批趋势</h2>
              <span className="num text-xs text-ink-2">日均 {weeklyBars.avg} 笔</span>
            </div>
            <div
              className="flex h-36 items-end justify-between gap-2.5 px-1 pt-5"
              role="group"
              aria-label="近 7 日审批趋势柱状图"
            >
              {weeklyBars.items.map((item, idx) => (
                <button
                  key={`${item.rawLabel}-${idx}`}
                  type="button"
                  aria-label={`${item.label}：提交 ${item.submitted} 笔，通过 ${item.approved} 笔`}
                  className="relative flex h-full flex-1 flex-col items-center justify-end gap-1.5 focus-visible:outline-none"
                  onMouseEnter={() => setHoveredBarIndex(idx)}
                  onMouseLeave={() => setHoveredBarIndex(null)}
                  onFocus={() => setHoveredBarIndex(idx)}
                  onBlur={() => setHoveredBarIndex(null)}
                  onClick={() => setHoveredBarIndex((prev) => (prev === idx ? null : idx))}
                >
                  {hoveredBarIndex === idx ? (
                    <div className="pointer-events-none absolute -top-6 z-10 whitespace-nowrap rounded-[6px] border border-line bg-surface/95 px-2 py-0.5 text-xs font-medium text-ink shadow-sm">
                      <span className="num">
                        提交 {item.submitted} · 通过 {item.approved}
                      </span>
                    </div>
                  ) : null}
                  <div
                    className={cn(
                      'w-full rounded-t-[6px] transition-all duration-200',
                      item.isToday
                        ? 'border-t border-white/30 bg-primary shadow-sm'
                        : cn(
                            'border-t border-white/80 dark:border-primary/40',
                            barOpacityClasses[idx % barOpacityClasses.length],
                          ),
                    )}
                    style={{ height: `${item.heightPct}%` }}
                  />
                  <span
                    className={cn(
                      'num text-xs',
                      item.isToday ? 'font-semibold text-ink' : 'text-ink-3',
                    )}
                  >
                    {item.label}
                  </span>
                </button>
              ))}
            </div>
          </Card>

          <Card className="p-5">
            <div className="mb-3.5 flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight text-ink">最近动态</h2>
              <Link
                to="/workspace/applications"
                className="text-xs text-ink-2 transition-colors hover:text-ink"
              >
                全部
              </Link>
            </div>
            {data.activities.length === 0 ? (
              <p className="py-4 text-center text-xs text-ink-3">暂无最新动态</p>
            ) : (
              <ul className="space-y-3.5">
                {data.activities.slice(0, 4).map((activity, idx) => (
                  <li key={activity.id} className="flex items-start gap-2.5">
                    <span
                      className={cn(
                        'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                        idx === 0
                          ? 'bg-ink dark:bg-primary'
                          : idx === 1
                            ? 'bg-ink-2 dark:bg-success'
                            : 'bg-ink-3 dark:bg-warning',
                      )}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="text-[13px] leading-snug text-ink">
                        <span className="font-medium">{activity.title}</span>
                        {activity.description ? (
                          <span className="text-ink-2"> · {activity.description}</span>
                        ) : null}
                      </p>
                      <span className="num text-xs text-ink-3">
                        {activity.actor} · {activity.at}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-white/80 bg-primary/[0.06] text-ink dark:border-line dark:bg-muted dark:text-ink-2">
                <Link2 className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-ink">
                  微信通道 · {data.channelBinding.bound ? '已绑定' : '未绑定'}
                </p>
                <p className="truncate text-xs text-ink-3">
                  {data.channelBinding.bound
                    ? data.channelBinding.channel
                    : '扫码绑定后即时接收审批提醒'}
                </p>
              </div>
            </div>
            <Button
              size="sm"
              variant={data.channelBinding.bound ? 'outline' : 'primary'}
              className="shrink-0 rounded-full px-3"
              disabled={binding.isPending}
              onClick={() => binding.mutate()}
            >
              {binding.isPending ? '绑定中…' : data.channelBinding.bound ? '重绑' : '绑定'}
            </Button>
          </Card>
        </div>
      </section>
    </div>
  );
}
