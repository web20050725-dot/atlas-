import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  Activity,
  ArrowRight,
  Bot,
  BrainCircuit,
  CircleHelp,
  Gauge,
  MessageSquare,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { agentApi } from '@/features/agent/api';
import { FloatingBallConfigCard } from '@/features/system/components/FloatingBallConfigCard';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

function number(value: number | undefined): string {
  return (value ?? 0).toLocaleString('zh-CN');
}

const INDUSTRY_LABELS: Record<string, string> = {
  manufacturing: '制造业',
  trading: '贸易',
  general: '综合',
};

function text(value: unknown): string {
  if (Array.isArray(value)) return value.join('、');
  return typeof value === 'string' && value ? value : '—';
}

function industryText(value: unknown): string {
  return typeof value === 'string' ? (INDUSTRY_LABELS[value] ?? value) : '—';
}

export default function AgentCenterPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const canConfig = Boolean(user?.isConfigAdmin || user?.permissions.includes('*'));
  const profile = useQuery({ queryKey: queryKeys.agent.profile, queryFn: agentApi.profile });
  const guide = useQuery({ queryKey: queryKeys.agent.guide, queryFn: agentApi.guideMap });
  const usage = useQuery({ queryKey: queryKeys.agent.usage(), queryFn: () => agentApi.usage() });
  const missed = useQuery({
    queryKey: queryKeys.agent.missed,
    queryFn: () => agentApi.missedQueries(),
  });

  const resolve = useMutation({
    mutationFn: (id: string) => agentApi.resolveMissed(id),
    onSuccess: () => {
      toast.success('已标记为已处理');
      void queryClient.invalidateQueries({ queryKey: queryKeys.agent.missed });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const onboarding = profile.data?.onboarding;
  const answers = onboarding?.answers ?? {};
  const modules = guide.data?.modules ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="智能体中心"
        description="查看公司基本信息、启用进度、未命中制度问题与助手使用概况；所有配置修改均需确认后才生效。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => navigate('/agent/runs')}>
              <Activity className="h-4 w-4" /> 运行观测台
            </Button>
            <Button variant="outline" onClick={() => navigate('/agent/guest-support')}>
              <MessageSquare className="h-4 w-4" /> 访客客服
            </Button>
            <Button onClick={() => navigate('/studio/chat')}>
              <Wand2 className="h-4 w-4" /> 打开配置对话
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-muted/40 px-4 py-3 text-xs leading-6 text-ink-2">
        <Sparkles className="h-4 w-4 text-primary" />
        安全保障：助手仅按当前账号权限运行；任何流程与表单修改都需管理员预览确认后才会生效，绝不擅自改动线上配置。
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Bot className="h-4 w-4" /> 公司基本信息
              </CardTitle>
              <CardDescription>决定推荐的行业功能包、部门默认值与引导步骤。</CardDescription>
            </div>
            <StatusTag
              label={
                onboarding?.status === 'completed'
                  ? '引导已完成'
                  : onboarding?.status === 'in_progress'
                    ? '引导进行中'
                    : '未开始'
              }
              tone={onboarding?.status === 'completed' ? 'success' : 'warning'}
            />
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-control bg-muted/50 px-3 py-2">
                <p className="text-[11px] text-ink-3">行业</p>
                <p className="mt-0.5 text-ink">
                  {industryText(answers.industry ?? profile.data?.profile.industry)}
                </p>
              </div>
              <div className="rounded-control bg-muted/50 px-3 py-2">
                <p className="text-[11px] text-ink-3">规模</p>
                <p className="mt-0.5 text-ink">
                  {text(answers.scale ?? profile.data?.profile.size)}
                </p>
              </div>
              <div className="rounded-control bg-muted/50 px-3 py-2">
                <p className="text-[11px] text-ink-3">部门 / 车间</p>
                <p className="mt-0.5 text-ink">{text(answers.departments)}</p>
              </div>
              <div className="rounded-control bg-muted/50 px-3 py-2">
                <p className="text-[11px] text-ink-3">优先事项</p>
                <p className="mt-0.5 text-ink">{text(answers.priorities)}</p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs text-ink-2">
              <span>引导进度：{onboarding?.step ?? 0} / 3 问</span>
              <Button variant="ghost" size="sm" onClick={() => navigate('/studio/chat')}>
                继续完善 <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <MessageSquare className="h-4 w-4" /> 启用进度清单
            </CardTitle>
            <CardDescription>按模块统计上线准备度，跟着下一步逐项补齐即可。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {modules.map((module) => (
              <div key={module.code}>
                <div className="flex items-center justify-between text-xs text-ink-2">
                  <span>{module.name}</span>
                  <span>
                    {module.done}/{module.total}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${Math.min(100, module.percent)}%` }}
                  />
                </div>
              </div>
            ))}
            {modules.length === 0 && <p className="text-xs text-ink-3">暂无启用进度数据。</p>}
            <div className="space-y-1.5 border-t border-line pt-2">
              {(guide.data?.next ?? []).slice(0, 3).map((task) => (
                <div key={task.code} className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate text-ink">{task.title}</span>
                  <span className="shrink-0 text-ink-3">{task.estMinutes} 分钟</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <CircleHelp className="h-4 w-4" /> 待补充的制度问题
          </CardTitle>
          <CardDescription>
            员工问过但知识库暂未找到的问题会汇总在这里，补充文档后点「已处理」。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {(missed.data?.items ?? []).map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-3 rounded-control border border-line px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm text-ink">{item.question}</p>
                <p className="text-[11px] text-ink-3">
                  {item.channel === 'wechat_clawbot' ? '微信' : '网页'} · {item.createdAt}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={resolve.isPending}
                onClick={() => resolve.mutate(item.id)}
              >
                已处理
              </Button>
            </div>
          ))}
          {(missed.data?.items ?? []).length === 0 && (
            <p className="text-xs text-ink-3">暂无待补充的问题。</p>
          )}
        </CardContent>
      </Card>

      {canConfig && <FloatingBallConfigCard />}

      <details className="rounded-card border border-line bg-surface p-4">
        <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-medium text-ink-2 hover:text-ink">
          <span className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-ink-3" /> 运维与模型成本监控（供 IT 人员查看）
          </span>
          <span className="text-xs text-ink-3">点击展开 Token、延迟与失败统计</span>
        </summary>
        <div className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              {
                label: '模型调用',
                value: number(usage.data?.calls),
                hint: '近 30 天',
                icon: Activity,
              },
              {
                label: 'Token 总量',
                value: number((usage.data?.promptTokens ?? 0) + (usage.data?.completionTokens ?? 0)),
                hint: `输入 ${number(usage.data?.promptTokens)} / 输出 ${number(usage.data?.completionTokens)}`,
                icon: BrainCircuit,
              },
              {
                label: '平均延迟',
                value: `${number(usage.data?.avgLatencyMs)} ms`,
                hint: '端到端',
                icon: Gauge,
              },
              {
                label: '失败调用',
                value: number(usage.data?.failures),
                hint: '含熔断与超时',
                icon: CircleHelp,
              },
            ].map((item) => (
              <div
                key={item.label}
                className="flex items-start justify-between rounded-control border border-line bg-canvas p-3"
              >
                <div>
                  <p className="text-xs text-ink-3">{item.label}</p>
                  <p className="mt-1 text-xl font-semibold text-ink num">{item.value}</p>
                  <p className="mt-0.5 text-[11px] text-ink-3">{item.hint}</p>
                </div>
                <item.icon className="h-4 w-4 text-ink-3" />
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-ink-2">按模型拆分用量</p>
            {(usage.data?.byModel ?? []).map((model) => (
              <div
                key={model.model}
                className="flex items-center justify-between rounded-control border border-line px-3 py-2 text-xs"
              >
                <span className="truncate font-medium text-ink">{model.model}</span>
                <span className="text-ink-3">
                  {number(model.calls)} 次 · 输入 {number(model.promptTokens)} / 输出{' '}
                  {number(model.completionTokens)}
                </span>
              </div>
            ))}
            {(usage.data?.byModel ?? []).length === 0 && (
              <p className="text-xs text-ink-3">暂无模型调用记录。</p>
            )}
          </div>
        </div>
      </details>
    </div>
  );
}
