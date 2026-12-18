import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { EChartsOption } from 'echarts';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  BookOpen,
  Building2,
  CheckCircle2,
  Loader2,
  Send,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { toast } from 'sonner';
import { EChart, StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { designTokens } from '@/design/tokens';
import { agentApi, type AgentCard, type AgentChatResult, type AgentMode } from '../api';
import { cn } from '@/lib/utils';

type AgentUiMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  card?: AgentCard | null;
  citations?: Array<{ title: string; section?: string }>;
  images?: Array<{ url: string; title: string; sectionTitle?: string; alt?: string }>;
  degraded?: boolean;
};

const MODE_META: Record<AgentMode, { label: string; description: string; prompts: string[] }> = {
  qa: {
    label: '制度问答',
    description: '查公司制度、报销标准与操作规程，回答附带出处。',
    prompts: ['差旅报销标准是多少？', '采购制度里审批权限怎么规定？', '年假有多少天？'],
  },
  action: {
    label: '办事助手',
    description: '报销、请假、采购、报工、查进度，先出草稿确认后再提交。',
    prompts: ['报销昨天打车去机场 86 元', '请假 2 天', '我的报销到哪了'],
  },
  config: {
    label: '配置助手',
    description: '用对话调整流程、表单与权限，预览确认发布后才生效。',
    prompts: ['采购 5000 元以下别给总经理批', '把付款凭证号字段设为必填', '看完善度地图'],
  },
};

function toUiMessage(message: {
  id: string;
  role: string;
  content: string | null;
  cardJson?: AgentCard | null;
}): AgentUiMessage {
  return {
    id: message.id,
    role: message.role === 'user' ? 'user' : 'assistant',
    content: message.content ?? '',
    card: message.cardJson ?? null,
  };
}

function cardText(card: AgentCard, key: string): string | undefined {
  const value = card[key];
  return typeof value === 'string' ? value : undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/** WP-29：对话问数结构化图表块，复用 @atlas/ui-web 的 EChart 渲染。 */
function ChartCardView({ card }: { card: AgentCard }) {
  const title = cardText(card, 'title') ?? '数据图表';
  const chartType = card.chartType === 'line' || card.chartType === 'pie' ? card.chartType : 'bar';
  const unit = cardText(card, 'unit') ?? '';
  const categories = Array.isArray(card.categories) ? card.categories.map((item) => String(item)) : [];
  const rawSeries = Array.isArray(card.series)
    ? (card.series as Array<{ name?: unknown; data?: unknown }>)
        .map((item) => ({
          name: String(item.name ?? ''),
          data: Array.isArray(item.data) ? item.data.map((value) => Number(value ?? 0)) : [],
        }))
        .filter((item) => item.data.length > 0)
    : [];

  const option = useMemo<EChartsOption>(() => {
    if (categories.length === 0 || rawSeries.length === 0) return {};
    if (chartType === 'pie') {
      return {
        color: [
          designTokens.color.primary,
          designTokens.color.success,
          designTokens.color.warning,
          designTokens.color.ink3,
        ],
        tooltip: {
          trigger: 'item',
          formatter: unit ? `{b}: {c}${unit} ({d}%)` : '{b}: {c} ({d}%)',
        },
        legend: { bottom: 0, textStyle: { color: designTokens.color.ink2 } },
        series: [
          {
            type: 'pie',
            radius: ['45%', '70%'],
            center: ['50%', '44%'],
            label: { show: false },
            data: categories.map((name, index) => ({
              name,
              value: rawSeries[0]?.data[index] ?? 0,
            })),
          },
        ],
      };
    }
    return {
      color: [
        designTokens.color.primary,
        designTokens.color.success,
        designTokens.color.warning,
        designTokens.color.ink3,
      ],
      tooltip: { trigger: 'axis' },
      ...(rawSeries.length > 1
        ? { legend: { top: 0, textStyle: { color: designTokens.color.ink2 } } }
        : {}),
      grid: {
        left: 8,
        right: 8,
        bottom: 0,
        top: rawSeries.length > 1 ? 32 : 16,
        containLabel: true,
      },
      xAxis: {
        type: 'category',
        data: categories,
        axisLine: { lineStyle: { color: designTokens.color.line } },
        axisLabel: { color: designTokens.color.ink3 },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: designTokens.color.line } },
        axisLabel: {
          color: designTokens.color.ink3,
          formatter: unit ? `{value}${unit}` : '{value}',
        },
      },
      series: rawSeries.map((item) => ({
        name: item.name,
        type: chartType === 'line' ? 'line' : 'bar',
        smooth: chartType === 'line',
        barMaxWidth: 22,
        ...(chartType === 'bar' ? { itemStyle: { borderRadius: [4, 4, 0, 0] } } : {}),
        data: item.data,
      })),
    };
  }, [card]);

  if (categories.length === 0 || rawSeries.length === 0) {
    return (
      <div className="mt-2 rounded-control border border-line bg-surface/80 p-3 text-xs text-ink-3">
        暂无可视化数据。
      </div>
    );
  }

  return (
    <div className="mt-2 w-[320px] max-w-full rounded-control border border-line bg-surface p-2">
      <div className="mb-1 flex items-center justify-between gap-2 px-1">
        <p className="truncate text-xs font-medium text-ink">{title}</p>
        <span className="shrink-0 text-[10px] text-ink-3">受数据权限约束</span>
      </div>
      <EChart option={option} height={220} ariaLabel={`${title}（${chartType}）`} />
    </div>
  );
}

function CardView({
  card,
  confirmed,
  allowPublish,
  publishPending,
  onConfirmDraft,
  onChooseText,
  onPublish,
}: {
  card: AgentCard;
  confirmed: boolean;
  allowPublish: boolean;
  publishPending: boolean;
  onConfirmDraft: () => void;
  onChooseText: (text: string) => void;
  onPublish: () => void;
}) {
  if (card.type === 'chart') {
    return <ChartCardView card={card} />;
  }

  if (card.type === 'action_draft') {
    const missing = stringList(card.missingFields);
    return (
      <div className="mt-2 rounded-control border border-primary/20 bg-primary/5 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-ink">
          <Wand2 className="h-4 w-4 text-primary" />
          {cardText(card, 'objectName') ?? '办事草稿'}
        </div>
        {cardText(card, 'summary') && (
          <p className="mt-1 text-xs leading-5 text-ink-2">{cardText(card, 'summary')}</p>
        )}
        {missing.length > 0 && (
          <p className="mt-1 text-xs text-warning">还缺：{missing.join('、')}</p>
        )}
        <div className="mt-2 flex items-center gap-2">
          <Button size="sm" disabled={confirmed} onClick={onConfirmDraft}>
            {confirmed ? '已提交' : '确认提交'}
          </Button>
          {!confirmed && <span className="text-[11px] text-ink-3">确认后才会真实写入业务记录</span>}
        </div>
      </div>
    );
  }

  if (card.type === 'record_choices') {
    const items = Array.isArray(card.items) ? (card.items as Array<Record<string, unknown>>) : [];
    return (
      <div className="mt-2 space-y-1 rounded-control border border-line bg-muted/50 p-2">
        {items.map((item, index) => {
          const keyword = String(item.recordSerialNo ?? item.recordTitle ?? '');
          return (
            <button
              key={`${keyword}-${index}`}
              type="button"
              onClick={() => keyword && onChooseText(keyword)}
              className="flex w-full items-center justify-between gap-2 rounded-control px-2 py-1.5 text-left text-xs text-ink hover:bg-surface"
            >
              <span className="truncate">
                {String(item.recordTitle ?? '待审批记录')}
                {item.recordSerialNo ? ` · ${String(item.recordSerialNo)}` : ''}
              </span>
              <span className="shrink-0 text-ink-3">{String(item.nodeName ?? '')}</span>
            </button>
          );
        })}
      </div>
    );
  }

  if (card.type === 'config_org_confirm') {
    const departments = Array.isArray(card.departments)
      ? (card.departments as Array<Record<string, unknown>>)
      : [];
    const scale = cardText(card, 'scale');
    return (
      <div className="mt-2 rounded-control border border-line bg-surface/70 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-ink">
          <Building2 className="h-4 w-4 text-primary" /> 初版组织架构（待确认）
        </div>
        {scale && <p className="mt-1 text-xs text-ink-2">规模：{scale}</p>}
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {departments.map((item, index) => (
            <span
              key={`${String(item.name ?? '')}-${index}`}
              className="rounded-full border border-line px-2 py-0.5 text-[11px] text-ink-2"
            >
              {String(item.name ?? '')}
              <span className="ml-1 text-ink-3">{String(item.type ?? '')}</span>
            </span>
          ))}
        </div>
        <p className="mt-2 text-[11px] text-ink-3">
          要补充直接说部门名；没问题回复「确认」，我就生成组织架构变更集。
        </p>
      </div>
    );
  }

  if (card.type === 'config_org_changeset') {
    const unitCount = typeof card.unitCount === 'number' ? card.unitCount : null;
    return (
      <div className="mt-2 rounded-control border border-warning/30 bg-warning/5 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-ink">
            {cardText(card, 'title') ?? '初版组织架构'}
          </span>
          <StatusTag label="未发布" tone="warning" />
        </div>
        <p className="mt-1 text-xs leading-5 text-ink-2">
          {unitCount ? `共 ${unitCount} 个组织单位。` : '组织单位已经准备好。'}
          发布之后才真正生效。
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Link to="/system/changesets" className="text-xs text-primary hover:underline">
            去「配置版本」发布 →
          </Link>
          <Link to="/org" className="text-xs text-primary hover:underline">
            查看组织架构
          </Link>
        </div>
      </div>
    );
  }

  if (card.type === 'config_org_summary') {
    const units = Array.isArray(card.units) ? (card.units as Array<Record<string, unknown>>) : [];
    const options = Array.isArray(card.options)
      ? (card.options as Array<Record<string, unknown>>)
      : [];
    return (
      <div className="mt-2 rounded-control border border-success/30 bg-success/5 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-ink">
          <Building2 className="h-4 w-4 text-success" /> 组织架构已就绪
          <span className="text-[11px] font-normal text-ink-3">共 {units.length} 个单位</span>
        </div>
        <div className="mt-1.5 max-h-48 space-y-0.5 overflow-y-auto">
          {units.map((unit, index) => (
            <div
              key={`${String(unit.name ?? '')}-${index}`}
              className="flex items-center gap-1.5 text-[11px]"
              style={{ paddingLeft: `${Number(unit.depth ?? 0) * 14}px` }}
            >
              <span className="text-ink-3">{String(unit.type ?? '')}</span>
              <span className="text-ink">{String(unit.name ?? '')}</span>
            </div>
          ))}
        </div>
        {options.length > 0 && (
          <div className="mt-2 border-t border-line/70 pt-2">
            <p className="text-[11px] text-ink-2">
              {typeof card.question === 'string' ? card.question : '下一步'}
            </p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {options.map((option) => (
                <button
                  key={String(option.value ?? '')}
                  type="button"
                  onClick={() => onChooseText(`${String(option.value ?? '')} ${String(option.label ?? '')}`.trim())}
                  className="rounded-full border border-line px-2.5 py-1 text-[11px] text-ink-2 hover:border-primary hover:text-primary"
                >
                  {String(option.value ?? '')} · {String(option.label ?? '')}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Link to="/org" className="text-xs text-primary hover:underline">
            打开组织架构 →
          </Link>
          <Link to="/system/changesets" className="text-xs text-primary hover:underline">
            配置版本
          </Link>
        </div>
      </div>
    );
  }

  if (card.type === 'config_questions') {
    const options = Array.isArray(card.options)
      ? (card.options as Array<Record<string, unknown>>)
      : [];
    if (options.length === 0) return null;
    return (
      <div className="mt-2 space-y-1.5">
        {typeof card.question === 'string' && (
          <p className="text-[11px] text-ink-2">{card.question}</p>
        )}
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <button
              key={String(option.value ?? '')}
              type="button"
              onClick={() => onChooseText(`${String(option.value ?? '')} ${String(option.label ?? '')}`.trim())}
              className="rounded-full border border-line px-2.5 py-1 text-[11px] text-ink-2 hover:border-primary hover:text-primary"
            >
              {String(option.value ?? '')} · {String(option.label ?? '')}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (card.type === 'config_changeset') {
    const impact = (card.impact ?? {}) as Record<string, unknown>;
    const warnings = stringList(impact.warnings);
    const published = card.published === true;
    return (
      <div className="mt-2 rounded-control border border-warning/30 bg-warning/5 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-ink">
            {cardText(card, 'title') ?? '待发布的配置修改'}
          </span>
          <StatusTag
            label={published ? '已生效' : '待发布'}
            tone={published ? 'success' : 'warning'}
          />
        </div>
        <p className="mt-1 text-xs leading-5 text-ink-2">
          修改编号 {cardText(card, 'changesetId') ?? ''}；
          {published ? '已发布并生效，如需恢复可随时说「改回上一版」。' : '确认发布前不会影响线上配置。'}
        </p>
        <div className="mt-1 grid grid-cols-3 gap-1 text-[11px] text-ink-2">
          <span>影响记录 {String(impact.affectedRecords ?? 0)}</span>
          <span>在途审批 {String(impact.runningFlows ?? 0)}</span>
          <span>影响人员 {String(impact.affectedUsers ?? 0)}</span>
        </div>
        {warnings.length > 0 && (
          <p className="mt-2 flex items-start gap-1 text-[11px] text-warning">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {warnings.join('；')}
          </p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Link to="/system/changesets" className="text-xs text-primary hover:underline">
            去配置版本查看
          </Link>
          {allowPublish && !published && (
            <Button size="sm" variant="outline" disabled={publishPending} onClick={onPublish}>
              {publishPending ? '发布中…' : '确认发布'}
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (card.type === 'config_published') {
    return (
      <div className="mt-2 flex items-center gap-2 rounded-control border border-success/30 bg-success/5 px-3 py-2 text-xs text-ink">
        <CheckCircle2 className="h-4 w-4 text-success" /> 配置已发布，相关页面刷新后生效。
      </div>
    );
  }

  if (card.type === 'suggestion_card') {
    const title = cardText(card, 'title') ?? '你可以试试下面这些操作';
    const rawOptions = Array.isArray(card.options)
      ? (card.options as Array<{ label?: unknown; prompt?: unknown; path?: unknown }>)
      : [];
    const options = rawOptions.filter(
      (item): item is { label: string; prompt?: string; path?: string } =>
        typeof item?.label === 'string' && item.label.trim().length > 0,
    );
    return (
      <div className="mt-2 rounded-control border border-line bg-surface p-3">
        <p className="text-xs font-medium text-ink">{title}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {options.map((opt) =>
            typeof opt.path === 'string' && opt.path.startsWith('/') ? (
              <Link
                key={opt.label}
                to={opt.path}
                className="inline-flex items-center rounded-full border border-line bg-muted/50 px-2.5 py-1 text-[11px] font-medium text-primary hover:border-primary hover:bg-primary/5"
              >
                {opt.label}
              </Link>
            ) : (
              <button
                key={opt.label}
                type="button"
                onClick={() => onChooseText(typeof opt.prompt === 'string' ? opt.prompt : opt.label)}
                className="rounded-full border border-line bg-surface px-2.5 py-1 text-left text-[11px] text-ink-2 hover:border-primary hover:text-primary"
              >
                {opt.label}
              </button>
            ),
          )}
        </div>
      </div>
    );
  }

  if (card.type === 'permission_denied') {
    const rawOptions = Array.isArray(card.options)
      ? (card.options as Array<{ label?: unknown; prompt?: unknown; path?: unknown }>)
      : [];
    const options = rawOptions.filter(
      (item): item is { label: string; prompt?: string; path?: string } =>
        typeof item?.label === 'string' && item.label.trim().length > 0,
    );
    return (
      <div className="mt-2 space-y-2 rounded-control border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-ink-2">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
          <span>此操作需要管理员权限，如需调整流程或表单请联系公司管理员。</span>
        </div>
        {options.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pl-5">
            {options.map((opt) => (
              <button
                key={opt.label}
                type="button"
                onClick={() => onChooseText(typeof opt.prompt === 'string' ? opt.prompt : opt.label)}
                className="rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] text-ink-2 hover:border-primary hover:text-primary"
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return null;
}

export function AgentChatPanel({
  mode,
  focus,
  allowPublish = false,
  onPublished,
  className,
}: {
  mode: AgentMode;
  focus?: Record<string, unknown>;
  allowPublish?: boolean;
  onPublished?: () => void;
  className?: string;
}) {
  const meta = MODE_META[mode];
  const [conversationId, setConversationId] = useState<string>();
  const [messages, setMessages] = useState<AgentUiMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [confirmedCards, setConfirmedCards] = useState<Record<string, boolean>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef(focus);
  focusRef.current = focus;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void agentApi
      .createConversation(mode, 'web', focusRef.current)
      .then(async (conversation) => {
        if (cancelled) return;
        setConversationId(conversation.id);
        const history = await agentApi.messages(conversation.id);
        if (cancelled) return;
        setMessages(history.items.map(toUiMessage));
      })
      .catch((error: Error) => {
        if (!cancelled) toast.error(`智能体会话初始化失败：${error.message}`);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // 会话在面板挂载时创建；上下文通过每次 chat 的 focus 传递。
  }, [mode]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, [messages, loading]);

  const chat = useMutation({
    mutationFn: (content: string) => {
      if (!conversationId) throw new Error('会话尚未就绪');
      return agentApi.chat(conversationId, content, focusRef.current);
    },
    onSuccess: (result: AgentChatResult) => {
      setMessages((prev) => [
        ...prev,
        {
          id: result.messageId,
          role: 'assistant',
          content: result.answer,
          card: result.card ?? null,
          citations: result.citations,
          images: result.images ?? [],
          degraded: result.degraded,
        },
      ]);
      if (result.card?.type === 'config_published') {
        const publishedId = cardText(result.card, 'changesetId');
        if (publishedId) {
          setMessages((prev) =>
            prev.map((message) =>
              message.card?.type === 'config_changeset' &&
              cardText(message.card, 'changesetId') === publishedId
                ? {
                    ...message,
                    content: message.content?.replace('未发布', '已发布') ?? message.content,
                    card: { ...message.card, published: true },
                  }
                : message,
            ),
          );
        }
        toast.success('配置已发布');
        onPublished?.();
      }
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const draftConfirm = useMutation({
    mutationFn: (draftId: string) =>
      agentApi.confirmActionDraft(draftId) as Promise<{
        messageId?: string;
        answer?: string;
        card?: AgentCard;
      }>,
    onSuccess: (result, draftId) => {
      setConfirmedCards((prev) => ({ ...prev, [draftId]: true }));
      setMessages((prev) => [
        ...prev,
        {
          id: result.messageId ?? `confirm-${draftId}`,
          role: 'assistant',
          content: result.answer ?? '已提交办事草稿。',
          card: result.card ?? null,
        },
      ]);
      toast.success('已提交并写入业务记录');
    },
    onError: (error: Error) => toast.error(error.message),
  });

  function submit(text: string) {
    const content = text.trim();
    if (!content || !conversationId || chat.isPending) return;
    setMessages((prev) => [...prev, { id: `local-${Date.now()}`, role: 'user', content }]);
    setInput('');
    chat.mutate(content);
  }

  // 只展示调用方提供的可读标签；缺省时不显示上下文条，避免把内部编码暴露给用户。
  const focusLabel = typeof focus?.label === 'string' ? focus.label.trim() : '';

  return (
    <section
      className={cn('flex min-h-0 flex-col rounded-card border border-line bg-surface', className)}
    >
      <header className="border-b border-line px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="grid h-8 w-8 place-items-center rounded-control bg-primary/10 text-primary">
              <Sparkles className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-ink">{meta.label}</h2>
              <p className="text-[11px] text-ink-3">{meta.description}</p>
            </div>
          </div>
          <StatusTag
            label={mode === 'config' ? '确认后生效' : mode === 'qa' ? '附带出处' : '先草稿后提交'}
            tone="neutral"
            className="shrink-0 whitespace-nowrap"
          />
        </div>
        {focusLabel && (
          <div className="mt-2 truncate rounded-control bg-muted px-2 py-1 text-[11px] text-ink-2">
            正在查看：{focusLabel}
          </div>
        )}
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {loading && (
          <div className="flex items-center gap-2 text-xs text-ink-3">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在准备会话…
          </div>
        )}
        {!loading && messages.length === 0 && (
          <div className="space-y-2">
            <p className="text-xs leading-5 text-ink-2">
              可以直接描述要办的事，或从下面的示例开始。
            </p>
            <div className="flex flex-wrap gap-1.5">
              {meta.prompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => submit(prompt)}
                  className="rounded-full border border-line px-2.5 py-1 text-left text-[11px] text-ink-2 hover:border-primary hover:text-primary"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((message) => (
          <div
            key={message.id}
            className={cn('flex', message.role === 'user' ? 'justify-end' : 'justify-start')}
          >
            <div
              className={cn(
                'max-w-[92%] rounded-card px-3 py-2 text-sm leading-6',
                message.role === 'user'
                  ? 'bg-primary text-primary-foreground'
                  : 'border border-line bg-muted/50 text-ink',
              )}
            >
              <p className="whitespace-pre-wrap break-words">{message.content}</p>
              {message.citations && message.citations.length > 0 && (
                <div className="mt-2 space-y-1 border-t border-line/70 pt-1.5">
                  {message.citations.map((citation, index) => (
                    <p key={`${citation.title}-${index}`} className="text-[11px] text-ink-3">
                      <BookOpen className="mr-1 inline h-3 w-3" />
                      {citation.title}
                      {citation.section ? ` · ${citation.section}` : ''}
                    </p>
                  ))}
                </div>
              )}
              {message.images && message.images.length > 0 && (
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {message.images.map((image, index) => (
                    <a
                      key={`${image.url}-${index}`}
                      href={image.url}
                      target="_blank"
                      rel="noreferrer"
                      className="group overflow-hidden rounded-md border border-line/70 bg-surface"
                    >
                      <img
                        src={image.url}
                        alt={image.alt ?? image.title}
                        className="max-h-40 w-full object-contain"
                        loading="lazy"
                      />
                      <span className="block truncate px-2 py-1 text-[11px] text-ink-3">
                        {image.title}
                        {image.sectionTitle ? ` · ${image.sectionTitle}` : ''}
                      </span>
                    </a>
                  ))}
                </div>
              )}
              {message.degraded && (
                <p className="mt-1 text-[11px] text-warning">
                  模型降级为抽取式回答，建议补充知识库。
                </p>
              )}
              {message.card && (
                <CardView
                  card={message.card}
                  confirmed={Boolean(
                    message.card.draftId && confirmedCards[String(message.card.draftId)],
                  )}
                  allowPublish={allowPublish}
                  publishPending={chat.isPending}
                  onConfirmDraft={() => {
                    const draftId = message.card?.draftId;
                    if (typeof draftId === 'string') draftConfirm.mutate(draftId);
                  }}
                  onChooseText={submit}
                  onPublish={() => submit('确认发布')}
                />
              )}
            </div>
          </div>
        ))}
        {chat.isPending && (
          <div className="flex items-center gap-2 text-xs text-ink-3">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> 智能体处理中…
          </div>
        )}
      </div>

      <footer className="border-t border-line p-3">
        <div className="flex items-end gap-2">
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submit(input);
              }
            }}
            rows={2}
            placeholder={`输入消息，Enter 发送，Shift+Enter 换行`}
            className="min-h-[44px] flex-1 resize-none rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-primary"
          />
          <Button
            size="md"
            aria-label="发送消息"
            disabled={!input.trim() || !conversationId || chat.isPending}
            onClick={() => submit(input)}
          >
            <Send className="h-4 w-4" />
          </Button>
        </div>
        <p className="mt-1.5 text-[10px] text-ink-3">
          {mode === 'config'
            ? '所有配置修改均需你预览确认后才生效，改错随时可撤回。'
            : mode === 'qa'
              ? '回答来自公司制度文档并附带出处，未命中会自动提醒管理员补充。'
              : '所有提交和审批都会先弹出确认卡片，经过你确认后才会生效。'}
        </p>
      </footer>
    </section>
  );
}
