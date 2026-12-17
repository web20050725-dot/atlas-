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
        description="企业画像、完善度地图、知识库未命中与模型用量；所有配置改动仍然只生成变更集。"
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
        智能体只能调用被授予的受控工具；配置发布必须由配置管理员显式确认，任何智能体都不能自动发布。
      </div>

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
          <Card key={item.label}>
            <CardContent className="flex items-start justify-between p-4">
              <div>
                <p className="text-xs text-ink-3">{item.label}</p>
                <p className="mt-1 text-2xl font-semibold text-ink">{item.value}</p>
                <p className="mt-1 text-[11px] text-ink-3">{item.hint}</p>
              </div>
              <span className="grid h-9 w-9 place-items-center rounded-control bg-primary/10 text-primary">
                <item.icon className="h-4 w-4" />
              </span>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Bot className="h-4 w-4" /> 企业画像
              </CardTitle>
              <CardDescription>决定行业模板、组织默认值与引导任务。</CardDescription>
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
              <MessageSquare className="h-4 w-4" /> 完善度地图
            </CardTitle>
            <CardDescription>8 个基线任务，按模块统计完成度。</CardDescription>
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
            {modules.length === 0 && <p className="text-xs text-ink-3">暂无完善度数据。</p>}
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

      <div className="grid gap-4 xl:grid-cols-[1.1fr_0.9fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CircleHelp className="h-4 w-4" /> 知识库未命中
            </CardTitle>
            <CardDescription>未命中的问题会进入闭环，补知识或标记已处理。</CardDescription>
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
                    {item.channel} · {item.createdAt}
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
              <p className="text-xs text-ink-3">暂无未命中问题。</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <BrainCircuit className="h-4 w-4" /> 模型用量
            </CardTitle>
            <CardDescription>按模型拆分调用与 Token，用于成本归因。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {(usage.data?.byModel ?? []).map((model) => (
              <div key={model.model} className="rounded-control border border-line px-3 py-2">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate text-ink">{model.model}</span>
                  <span className="text-ink-2">{number(model.calls)} 次</span>
                </div>
                <p className="mt-0.5 text-[11px] text-ink-3">
                  输入 {number(model.promptTokens)} · 输出 {number(model.completionTokens)}
                </p>
              </div>
            ))}
            {(usage.data?.byModel ?? []).length === 0 && (
              <p className="text-xs text-ink-3">暂无模型调用记录。</p>
            )}
          </CardContent>
        </Card>
      </div>

      {canConfig && <FloatingBallConfigCard />}
    </div>
  );
}
