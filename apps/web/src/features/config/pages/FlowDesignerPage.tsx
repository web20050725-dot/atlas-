import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { GitCompareArrows, Save } from 'lucide-react';
import { FlowDesigner, FlowDiffView, StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';

export default function FlowDesignerPage() {
  const queryClient = useQueryClient();
  const flows = useQuery({ queryKey: queryKeys.config.flows, queryFn: configApi.flows });
  const [searchParams, setSearchParams] = useSearchParams();
  const selected = searchParams.get('code') ?? flows.data?.[0]?.code ?? '';
  const selectedNode = searchParams.get('node') ?? undefined;
  const selectFlow = (code: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('code', code);
    next.delete('node');
    setSearchParams(next, { replace: true });
  };
  const selectNode = (id: string | undefined) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set('node', id);
    else next.delete('node');
    setSearchParams(next, { replace: true });
  };
  const flowVersion = flows.data?.find((flow) => flow.code === selected)?.version ?? 0;

  const definition = useQuery({
    queryKey: queryKeys.config.flow(selected),
    queryFn: () => configApi.flow(selected),
    // 只有流程确实存在时才请求定义，避免空数据时打 404
    enabled:
      Boolean(selected) && Boolean(flows.data?.some((flow) => flow.code === selected)),
  });
  const draft = useQuery({
    queryKey: queryKeys.config.flowDraft(selected),
    queryFn: () => configApi.flowDraft(selected),
    enabled:
      Boolean(selected) && Boolean(flows.data?.some((flow) => flow.code === selected)),
  });

  const flowSummary = flows.data?.find((flow) => flow.code === selected);

  const save = useMutation({
    mutationFn: () =>
      configApi.createChangeset({
        title: `流程 ${flowSummary?.name ?? selected} 草稿发布`,
        operations: [
          {
            type: 'update',
            resource: 'flow.definition',
            payload: {
              code: selected,
              name: flowSummary?.name ?? selected,
              objectCode: flowSummary?.objectCode ?? '',
              definition: draft.data,
            },
          },
        ],
        autoApply: false,
      }),
    onSuccess: (result) => {
      toast.success(`变更集 ${result.id} 已创建，待配置管理员发布`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  const fieldLabels = { amount: '报销金额', category: '费用类型', expenseDate: '发生日期' };

  return (
    <div className="space-y-5">
      <PageHeader
        title="流程定义"
        description="线上版本只读，草稿版本可编辑；保存草稿生成变更集，发布后线上版本递增。"
        actions={
          <Button
            disabled={!draft.data || !flowSummary?.objectCode || save.isPending}
            onClick={() => save.mutate()}
          >
            <Save className="h-4 w-4" /> {save.isPending ? '正在生成…' : '保存草稿变更集'}
          </Button>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[240px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">流程清单</CardTitle>
            <CardDescription>{flows.data?.length ?? 0} 条流程</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1">
            {(flows.data ?? []).map((flow) => (
              <button
                key={flow.id}
                type="button"
                onClick={() => selectFlow(flow.code)}
                className={cn(
                  'w-full rounded-control px-3 py-2 text-left text-sm',
                  selected === flow.code ? 'bg-primary/10 text-primary' : 'text-ink hover:bg-muted',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{flow.name}</span>
                  <StatusTag
                    label={flow.status === 'ACTIVE' ? '线上' : '草稿'}
                    tone={flow.status === 'ACTIVE' ? 'success' : 'warning'}
                  />
                </div>
                <p className="mt-0.5 font-mono text-[10px] text-ink-3">
                  {flow.code} · v{flow.version} · 运行中 {flow.runningCount}
                </p>
              </button>
            ))}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-start justify-between space-y-0">
              <div>
                <CardTitle>{definition.data ? `草稿 v${flowVersion + 1}` : '流程设计器'}</CardTitle>
                <CardDescription>
                  点击节点查看节点键；红色/绿色标记为与线上版本的差异。
                </CardDescription>
              </div>
              <StatusTag label="草稿可编辑" tone="warning" />
            </CardHeader>
            <CardContent>
              {draft.data && definition.data ? (
                <FlowDesigner
                  definition={draft.data}
                  selectedId={selectedNode}
                  onSelect={selectNode}
                  fieldLabels={fieldLabels}
                />
              ) : (flows.data ?? []).length === 0 ? (
                <div className="grid h-64 place-items-center rounded-control bg-muted text-xs text-ink-3">
                  还没有流程定义，先在配置对话里生成一条再回来编辑
                </div>
              ) : (
                <div className="h-64 animate-pulse rounded-control bg-muted" />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <GitCompareArrows className="h-4 w-4" /> 与线上版本对比
              </CardTitle>
              <CardDescription>节点新增、删除、变更都会标出；用于发布前复核。</CardDescription>
            </CardHeader>
            <CardContent>
              {definition.data && draft.data ? (
                <FlowDiffView
                  before={definition.data}
                  after={draft.data}
                  fieldLabels={fieldLabels}
                />
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
