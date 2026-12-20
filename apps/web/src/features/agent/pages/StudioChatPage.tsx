import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, GitBranch, Layers, ListChecks, RefreshCw } from 'lucide-react';
import { FlowDesigner, StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';
import { cn } from '@/lib/utils';
import { agentApi } from '../api';
import { AgentChatPanel } from '../components/AgentChatPanel';

export default function StudioChatPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const user = useSessionStore((state) => state.user);
  const [searchParams, setSearchParams] = useSearchParams();
  const [previewVersion, setPreviewVersion] = useState(0);

  const flows = useQuery({ queryKey: queryKeys.config.flows, queryFn: configApi.flows });
  const forms = useQuery({ queryKey: queryKeys.config.forms, queryFn: configApi.forms });
  const guide = useQuery({ queryKey: queryKeys.agent.guide, queryFn: agentApi.guideMap });
  const changesets = useQuery({
    queryKey: queryKeys.config.changesets,
    queryFn: configApi.changesets,
  });

  const selectedCode = searchParams.get('code') ?? flows.data?.[0]?.code ?? '';
  const selectedNode = searchParams.get('node') ?? undefined;
  const selectedFlow = flows.data?.find((flow) => flow.code === selectedCode);

  const draft = useQuery({
    queryKey: queryKeys.config.flowDraft(selectedCode),
    queryFn: () => configApi.flowDraft(selectedCode),
    enabled: Boolean(selectedCode),
  });

  // 没有真实流程时不携带上下文，避免把内部编码（如 expense_approval）漏到界面上。
  const focus = useMemo<Record<string, unknown> | undefined>(() => {
    if (!selectedFlow) return undefined;
    return {
      type: selectedNode ? 'flow_node' : 'flow',
      code: selectedFlow.code,
      ...(selectedNode ? { node: selectedNode } : {}),
      label: `流程 ${selectedFlow.name}${selectedNode ? ` · 节点 ${selectedNode}` : ''}`,
    };
  }, [selectedFlow, selectedNode]);

  function selectFlow(code: string) {
    const next = new URLSearchParams(searchParams);
    next.set('code', code);
    next.delete('node');
    setSearchParams(next, { replace: true });
  }

  function selectNode(id: string | undefined) {
    const next = new URLSearchParams(searchParams);
    if (id) next.set('node', id);
    else next.delete('node');
    setSearchParams(next, { replace: true });
  }

  function refreshPreview() {
    setPreviewVersion((version) => version + 1);
    void queryClient.invalidateQueries({ queryKey: queryKeys.config.flows });
    void queryClient.invalidateQueries({ queryKey: queryKeys.config.forms });
    void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    void queryClient.invalidateQueries({ queryKey: queryKeys.agent.guide });
  }

  const pendingChangesets = (changesets.data ?? []).filter(
    (item) => item.status === 'DRAFT' || item.status === 'PENDING',
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title="配置对话工作台"
        description="左侧用自然语言改配置，右侧实时预览当前流程与节点；点击节点可把上下文指给智能体。"
        actions={
          <Button variant="outline" onClick={() => navigate('/agent')}>
            <Bot className="h-4 w-4" /> 返回智能体中心
          </Button>
        }
      />

      <div className="grid min-h-[620px] gap-4 xl:h-[calc(100vh-10rem)] xl:grid-cols-[minmax(360px,0.86fr)_1.14fr]">
        <AgentChatPanel
          mode="config"
          focus={focus}
          allowPublish
          onPublished={refreshPreview}
          className="h-full min-h-[560px]"
        />

        <div className="min-h-0 space-y-4 overflow-y-auto">
          <div className="grid gap-3 sm:grid-cols-3">
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-ink-3">配置版本</p>
                <p className="num mt-1 text-2xl font-semibold text-ink">
                  v{user?.configVersion ?? '—'}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-ink-3">业务对象 / 表单</p>
                <p className="num mt-1 text-2xl font-semibold text-ink">{forms.data?.length ?? 0}</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-ink-3">待发布变更集</p>
                <p className="num mt-1 text-2xl font-semibold text-ink">{pendingChangesets.length}</p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="flex-row items-start justify-between space-y-0">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <GitBranch className="h-4 w-4" /> 流程实时预览
                </CardTitle>
                <CardDescription>
                  当前指代：{selectedFlow?.name ?? '未选择流程'}
                  {selectedNode ? ` · 节点 ${selectedNode}` : ' · 未选节点'}
                </CardDescription>
              </div>
              <Button variant="ghost" size="sm" onClick={refreshPreview} aria-label="刷新预览">
                <RefreshCw className="h-4 w-4" />
              </Button>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {(flows.data ?? []).map((flow) => (
                  <button
                    key={flow.code}
                    type="button"
                    onClick={() => selectFlow(flow.code)}
                    className={cn(
                      'shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs transition',
                      selectedCode === flow.code
                        ? 'border-primary bg-primary/10 font-medium text-primary'
                        : 'border-line text-ink-2 hover:border-primary',
                    )}
                  >
                    {flow.name} · v{flow.version}
                  </button>
                ))}
              </div>
              {draft.data ? (
                <FlowDesigner
                  key={`${selectedCode}-${previewVersion}`}
                  definition={draft.data}
                  selectedId={selectedNode}
                  onSelect={selectNode}
                  fieldLabels={{
                    amount: '报销金额',
                    category: '费用类型',
                    expenseDate: '发生日期',
                  }}
                />
              ) : (
                <div className="grid h-64 place-items-center rounded-control bg-muted text-xs text-ink-3">
                  {(flows.data ?? []).length === 0
                    ? '还没有流程定义，可以让左侧助手帮你生成一条'
                    : '选择一条流程后显示草稿预览'}
                </div>
              )}
              <p className="text-xs text-ink-3">
                点击任意节点后，左侧对话会自动携带该节点作为上下文，可直接说“把这个节点改成……”。
              </p>
            </CardContent>
          </Card>

          <div className="grid gap-3 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <ListChecks className="h-4 w-4" /> 下一步引导
                </CardTitle>
                <CardDescription>来自完善度地图，完成后自动推进。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {(guide.data?.next ?? []).slice(0, 3).map((task) => (
                  <div key={task.code} className="rounded-control border border-line px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm text-ink">{task.title}</p>
                      <StatusTag label={`${task.estMinutes} 分钟`} tone="neutral" />
                    </div>
                  </div>
                ))}
                {(guide.data?.next ?? []).length === 0 && (
                  <p className="text-xs text-ink-3">暂无待办引导。</p>
                )}
                <Link to="/agent" className="inline-block text-xs text-primary hover:underline">
                  查看完整完善度地图
                </Link>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Layers className="h-4 w-4" /> 最近变更集
                </CardTitle>
                <CardDescription>所有智能体改动都必须经变更集发布。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {(changesets.data ?? []).slice(0, 4).map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm text-ink">{item.title ?? item.id}</p>
                      <p className="text-xs text-ink-3">
                        {item.source === 'agent' ? '智能体' : '人工'} · {item.operations} 项操作
                      </p>
                    </div>
                    <StatusTag
                      label={item.status === 'APPROVED' ? '已发布' : '草稿'}
                      tone={item.status === 'APPROVED' ? 'success' : 'warning'}
                    />
                  </div>
                ))}
                {(changesets.data ?? []).length === 0 && (
                  <p className="text-xs text-ink-3">还没有变更集。</p>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
