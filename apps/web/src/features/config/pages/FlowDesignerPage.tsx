import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  validateFlowDefinition,
  type AssigneeStrategy,
  type FlowDefinition,
  type FlowNode,
  type MultiApproverMode,
} from '@atlas/flow-core';
import { toast } from 'sonner';
import {
  CheckCircle2,
  GitBranch,
  GitCompareArrows,
  Mail,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  UserCheck,
} from 'lucide-react';
import {
  ConditionBuilder,
  ConfirmDialog,
  FlowDesigner,
  FlowDiffView,
  FormDrawer,
  FormField,
  Input,
  Select,
  StatusTag,
} from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { orgApi } from '@/features/org/api';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
import {
  cloneFlowDefinition,
  createBlankFlowDefinition,
  findFlowNode,
  insertFlowNodeAfter,
  removeFlowNode,
  updateFlowNode,
} from '../flow-editor.utils';

type ConditionValue = ComponentProps<typeof ConditionBuilder>['value'];

const DEFAULT_ROLES = [
  { code: 'dept_manager', name: '部门负责人' },
  { code: 'finance_manager', name: '财务经理' },
  { code: 'general_manager', name: '总经理' },
  { code: 'hr_admin', name: '人事管理员' },
  { code: 'warehouse_keeper', name: '仓库管理员' },
];

export default function FlowDesignerPage() {
  const queryClient = useQueryClient();
  const flows = useQuery({ queryKey: queryKeys.config.flows, queryFn: configApi.flows });
  const objects = useQuery({ queryKey: queryKeys.config.objects, queryFn: configApi.objects });
  const roles = useQuery({ queryKey: queryKeys.org.roles, queryFn: orgApi.roles });

  const [searchParams, setSearchParams] = useSearchParams();
  const selected = searchParams.get('code') ?? flows.data?.[0]?.code ?? '';
  const selectedNodeId = searchParams.get('node') ?? undefined;

  const [editableFlow, setEditableFlow] = useState<FlowDefinition | null>(null);
  const [dirty, setDirty] = useState(false);
  const [centerTab, setCenterTab] = useState<'canvas' | 'diff'>('canvas');
  const [deleteNodeConfirm, setDeleteNodeConfirm] = useState<FlowNode | null>(null);

  // 新建流程抽屉状态
  const [createOpen, setCreateOpen] = useState(false);
  const [newFlowName, setNewFlowName] = useState('');
  const [newFlowCode, setNewFlowCode] = useState('');
  const [newFlowObjectCode, setNewFlowObjectCode] = useState('');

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

  const flowSummary = flows.data?.find((flow) => flow.code === selected);
  const flowVersion = flowSummary?.version ?? 0;

  const definition = useQuery({
    queryKey: queryKeys.config.flow(selected),
    queryFn: () => configApi.flow(selected),
    enabled: Boolean(selected) && Boolean(flowSummary),
  });
  const draft = useQuery({
    queryKey: queryKeys.config.flowDraft(selected),
    queryFn: () => configApi.flowDraft(selected),
    enabled: Boolean(selected) && Boolean(flowSummary),
  });

  const targetObjectCode = flowSummary?.objectCode ?? '';
  const targetForm = useQuery({
    queryKey: queryKeys.config.form(targetObjectCode),
    queryFn: () => configApi.form(targetObjectCode),
    enabled: Boolean(targetObjectCode),
  });

  useEffect(() => {
    setEditableFlow(null);
    setDirty(false);
  }, [selected]);

  useEffect(() => {
    if (draft.data) {
      setEditableFlow(cloneFlowDefinition(draft.data));
      setDirty(false);
    }
  }, [draft.data, selected]);

  const activeNode: FlowNode | null = useMemo(() => {
    if (!editableFlow) return null;
    if (selectedNodeId) {
      return findFlowNode(editableFlow.root, selectedNodeId);
    }
    return editableFlow.root;
  }, [editableFlow, selectedNodeId]);

  const roleOptions = useMemo(() => {
    const merged = new Map<string, string>();
    for (const item of DEFAULT_ROLES) merged.set(item.code, item.name);
    for (const role of roles.data ?? []) merged.set(role.code, role.name);
    return Array.from(merged.entries()).map(([code, name]) => ({ code, name }));
  }, [roles.data]);

  const fieldLabels = useMemo(() => {
    const map: Record<string, string> = {
      amount: '金额',
      total_amount: '总金额',
      days: '天数',
      category: '费用类型',
      expenseDate: '发生日期',
    };
    for (const f of targetForm.data?.schema.fields ?? []) {
      map[f.code] = f.name;
    }
    return map;
  }, [targetForm.data]);

  const conditionFields = useMemo(() => {
    const fields = (targetForm.data?.schema.fields ?? [])
      .filter((f) => !f.hidden)
      .map((f) => ({
        value: f.code,
        label: f.name,
        type:
          f.type === 'number' || f.type === 'money' || f.type === 'percent'
            ? ('number' as const)
            : f.type === 'date' || f.type === 'datetime'
              ? ('date' as const)
              : f.type === 'select'
                ? ('select' as const)
                : ('text' as const),
      }));
    if (fields.length > 0) return fields;
    return [
      { value: 'amount', label: '金额', type: 'number' as const },
      { value: 'days', label: '天数', type: 'number' as const },
    ];
  }, [targetForm.data]);

  const mutateNode = (nodeId: string, updater: (node: FlowNode) => FlowNode) => {
    if (!editableFlow) return;
    setEditableFlow({
      ...editableFlow,
      root: updateFlowNode(editableFlow.root, nodeId, updater),
    });
    setDirty(true);
  };

  const handleInsertAfter = (kind: 'approve' | 'cc' | 'condition_gateway') => {
    if (!editableFlow || !activeNode || activeNode.type === 'end') return;
    const defaultField =
      conditionFields.find((f) => f.type === 'number')?.value ??
      conditionFields[0]?.value ??
      'amount';
    const { root, insertedId } = insertFlowNodeAfter(
      editableFlow.root,
      activeNode.id,
      kind,
      defaultField,
    );
    setEditableFlow({ ...editableFlow, root });
    setDirty(true);
    selectNode(insertedId);
    toast.success(
      kind === 'approve'
        ? '已插入审批节点，可在右侧修改审批人'
        : kind === 'cc'
          ? '已插入抄送节点'
          : '已插入条件分支，可在右侧设置判断条件',
    );
  };

  const handleRemoveActiveNode = () => {
    if (!editableFlow || !activeNode) return;
    if (activeNode.type === 'start' || activeNode.type === 'end') {
      toast.error('发起节点和结束节点不可删除');
      return;
    }
    const nextRoot = removeFlowNode(editableFlow.root, activeNode.id);
    setEditableFlow({ ...editableFlow, root: nextRoot });
    setDirty(true);
    selectNode(undefined);
    toast.success(`已删除节点「${activeNode.name}」`);
  };

  const saveMutation = useMutation({
    mutationFn: async (publishNow: boolean) => {
      if (!editableFlow || !flowSummary) throw new Error('请先选择审批流');
      const check = validateFlowDefinition(editableFlow);
      if (!check.valid) {
        throw new Error(`流程校验未通过：${check.issues.map((i) => i.message).join('；')}`);
      }
      const created = await configApi.createChangeset({
        title: `更新审批流「${flowSummary.name}」`,
        operations: [
          {
            op: 'flow.upsert',
            code: flowSummary.code,
            name: flowSummary.name,
            objectCode: flowSummary.objectCode,
            definition: editableFlow,
          },
        ],
        autoApply: false,
      });
      if (publishNow) {
        await configApi.applyChangeset(created.id);
      }
      return { id: created.id, publishNow };
    },
    onSuccess: ({ id, publishNow }) => {
      toast.success(
        publishNow
          ? '审批流已发布生效，后续新提交的单据将按新流程流转'
          : `修改草稿 ${id} 已保存，可在「配置版本」确认发布`,
      );
      setDirty(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.flows });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.flow(selected) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.flowDraft(selected) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : '保存失败，请检查流程'),
  });

  const createFlowMutation = useMutation({
    mutationFn: async () => {
      const name = newFlowName.trim();
      const objectCode = newFlowObjectCode || objects.data?.[0]?.code || '';
      if (!name) throw new Error('请输入审批流名称');
      if (!objectCode) throw new Error('请选择要绑定的业务单据');
      const code =
        newFlowCode.trim() || `flow_${objectCode}_${Date.now().toString(36).slice(-4)}`;
      const blank = createBlankFlowDefinition(`提交${name.replace(/审批流?$/, '')}`);
      const created = await configApi.createChangeset({
        title: `新建审批流「${name}」`,
        operations: [
          {
            op: 'flow.upsert',
            code,
            name,
            objectCode,
            definition: blank,
          },
        ],
        autoApply: false,
      });
      await configApi.applyChangeset(created.id);
      return code;
    },
    onSuccess: (code) => {
      toast.success('已新建并发布审批流，现在可以继续编排节点');
      setCreateOpen(false);
      setNewFlowName('');
      setNewFlowCode('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.flows });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
      selectFlow(code);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : '新建流程失败'),
  });

  const renderAssigneeEditor = (node: Extract<FlowNode, { assigneeStrategy: AssigneeStrategy }>) => {
    const strategy = node.assigneeStrategy;
    const changeStrategyType = (nextType: string) => {
      let nextStrategy: AssigneeStrategy;
      if (nextType === 'role') {
        nextStrategy = { type: 'role', roleCodes: [roleOptions[0]?.code ?? 'dept_manager'] };
      } else if (nextType === 'org_leader') {
        nextStrategy = { type: 'org_leader', orgTypeCode: 'dept' };
      } else if (nextType === 'starter_choose') {
        nextStrategy = { type: 'starter_choose', multiple: false };
      } else if (nextType === 'starter_self') {
        nextStrategy = { type: 'starter_self' };
      } else {
        nextStrategy = { type: 'direct_manager', level: 1 };
      }
      mutateNode(node.id, (n) => ({ ...n, assigneeStrategy: nextStrategy }) as FlowNode);
    };

    return (
      <div className="space-y-3">
        <FormField label={node.type === 'cc' ? '抄送对象方式' : '审批人指定方式'}>
          <Select
            aria-label="审批人指定方式"
            value={strategy.type}
            onChange={(event) => changeStrategyType(event.target.value)}
          >
            <option value="direct_manager">发起人的直属上级</option>
            <option value="role">指定审批角色（如财务经理、总经理）</option>
            <option value="org_leader">发起人所属部门/车间负责人</option>
            <option value="starter_choose">发起人提交时自选</option>
            {node.type === 'cc' ? <option value="starter_self">抄送发起人本人</option> : null}
          </Select>
        </FormField>

        {strategy.type === 'direct_manager' ? (
          <FormField label="向上审批层级">
            <Select
              aria-label="向上审批层级"
              value={String(strategy.level)}
              onChange={(event) =>
                mutateNode(
                  node.id,
                  (n) =>
                    ({
                      ...n,
                      assigneeStrategy: { type: 'direct_manager', level: Number(event.target.value) },
                    }) as FlowNode,
                )
              }
            >
              <option value="1">第 1 级直属主管</option>
              <option value="2">第 2 级上级领导</option>
            </Select>
          </FormField>
        ) : null}

        {strategy.type === 'role' ? (
          <FormField label="选择审批角色">
            <Select
              aria-label="选择审批角色"
              value={strategy.roleCodes[0] ?? 'dept_manager'}
              onChange={(event) =>
                mutateNode(
                  node.id,
                  (n) =>
                    ({
                      ...n,
                      assigneeStrategy: { type: 'role', roleCodes: [event.target.value] },
                    }) as FlowNode,
                )
              }
            >
              {roleOptions.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.name}
                </option>
              ))}
            </Select>
          </FormField>
        ) : null}

        {strategy.type === 'org_leader' ? (
          <FormField label="负责组织类型">
            <Select
              aria-label="负责组织类型"
              value={strategy.orgTypeCode}
              onChange={(event) =>
                mutateNode(
                  node.id,
                  (n) =>
                    ({
                      ...n,
                      assigneeStrategy: { type: 'org_leader', orgTypeCode: event.target.value },
                    }) as FlowNode,
                )
              }
            >
              <option value="dept">部门负责人</option>
              <option value="workshop">车间主任</option>
              <option value="company">公司负责人</option>
            </Select>
          </FormField>
        ) : null}

        {node.type === 'approve' ? (
          <FormField label="多人审批规则">
            <Select
              aria-label="多人审批规则"
              value={node.multiMode ?? 'or'}
              onChange={(event) =>
                mutateNode(
                  node.id,
                  (n) => ({ ...n, multiMode: event.target.value as MultiApproverMode }) as FlowNode,
                )
              }
            >
              <option value="or">或签（任一人同意即通过）</option>
              <option value="and">会签（需全部人员同意）</option>
              <option value="sequential">依次审批（按顺序逐一通过）</option>
            </Select>
          </FormField>
        ) : null}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="流程定义"
        description="点击画布中任意节点即可编辑审批人、插入新节点或配置条件分支；发布前可实时对比线上版本差异，改错随时可撤回。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setNewFlowObjectCode(objects.data?.[0]?.code ?? '');
                setCreateOpen(true);
              }}
            >
              <Plus className="h-4 w-4" /> 新建审批流
            </Button>
            {dirty && draft.data ? (
              <Button
                variant="outline"
                onClick={() => {
                  setEditableFlow(cloneFlowDefinition(draft.data));
                  setDirty(false);
                }}
              >
                <RotateCcw className="h-4 w-4" /> 还原
              </Button>
            ) : null}
            <Button
              variant="outline"
              disabled={!editableFlow || !flowSummary?.objectCode || saveMutation.isPending}
              onClick={() => saveMutation.mutate(false)}
            >
              <Save className="h-4 w-4" /> 保存草稿
            </Button>
            <Button
              disabled={!editableFlow || !flowSummary?.objectCode || saveMutation.isPending}
              onClick={() => saveMutation.mutate(true)}
            >
              <CheckCircle2 className="h-4 w-4" />
              {saveMutation.isPending ? '正在发布…' : '保存并发布'}
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[200px_minmax(0,1fr)] xl:grid-cols-[200px_minmax(0,1fr)_320px] 2xl:grid-cols-[220px_minmax(0,1fr)_340px]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>流程清单</CardTitle>
            <CardDescription>{flows.data?.length ?? 0} 条审批流</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1">
            {(flows.data ?? []).map((flow) => (
              <button
                key={flow.id}
                type="button"
                onClick={() => selectFlow(flow.code)}
                className={cn(
                  'w-full rounded-control px-3 py-2 text-left text-sm transition',
                  selected === flow.code ? 'bg-primary/10 text-primary' : 'text-ink hover:bg-muted',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{flow.name}</span>
                  <StatusTag
                    label={flow.status === 'ACTIVE' ? '线上' : '草稿'}
                    tone={flow.status === 'ACTIVE' ? 'success' : 'warning'}
                  />
                </div>
                <p className="num mt-0.5 text-xs text-ink-3">
                  版本 v{flow.version} · 在途 {flow.runningCount}
                </p>
              </button>
            ))}
          </CardContent>
        </Card>

        <div className="min-w-0 space-y-4">
          <Card className="min-w-0">
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
              <div>
                <CardTitle>
                  {flowSummary ? `${flowSummary.name} · 草稿 v${flowVersion + 1}` : '流程设计器'}
                </CardTitle>
                <CardDescription>
                  点击画布节点进行编辑，或切换至「版本对比」查看与线上流程的实时差异。
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-control border border-line bg-muted/60 p-0.5">
                  <button
                    type="button"
                    onClick={() => setCenterTab('canvas')}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-medium transition',
                      centerTab === 'canvas' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink',
                    )}
                  >
                    画布编排
                  </button>
                  <button
                    type="button"
                    onClick={() => setCenterTab('diff')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition',
                      centerTab === 'diff' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink',
                    )}
                  >
                    <GitCompareArrows className="h-3.5 w-3.5" /> 版本对比
                  </button>
                </div>
                <StatusTag label={dirty ? '已编辑未发布' : '草稿可编辑'} tone="warning" />
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {centerTab === 'canvas' ? (
                editableFlow ? (
                  <FlowDesigner
                    definition={editableFlow}
                    selectedId={activeNode?.id}
                    onSelect={selectNode}
                    fieldLabels={fieldLabels}
                  />
                ) : (flows.data ?? []).length === 0 ? (
                  <div className="grid h-64 place-items-center rounded-control bg-muted text-xs text-ink-3">
                    还没有审批流，点击右上角「新建审批流」或在配置对话中生成
                  </div>
                ) : (
                  <div className="h-64 animate-pulse rounded-control bg-muted" />
                )
              ) : definition.data && editableFlow ? (
                <FlowDiffView before={definition.data} after={editableFlow} fieldLabels={fieldLabels} />
              ) : (
                <p className="py-10 text-center text-sm text-ink-3">暂无线上的对照版本</p>
              )}
            </CardContent>
          </Card>
        </div>

        {/* 节点属性与编排面板 */}
        <Card className="min-w-0 lg:col-span-2 xl:col-span-1">
          <CardHeader>
            <CardTitle>节点配置与编排</CardTitle>
            <CardDescription>
              {activeNode ? `当前选中：${activeNode.name}` : '请在画布中点击任意节点'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {activeNode && activeNode.type !== 'end' ? (
              <div className="space-y-2 rounded-xl border border-line bg-muted/40 p-3">
                <p className="text-xs font-medium text-ink">在「{activeNode.name}」之后插入节点</p>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleInsertAfter('approve')}
                  >
                    <UserCheck className="h-3.5 w-3.5" /> + 审批节点
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => handleInsertAfter('cc')}>
                    <Mail className="h-3.5 w-3.5" /> + 抄送节点
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleInsertAfter('condition_gateway')}
                  >
                    <GitBranch className="h-3.5 w-3.5" /> + 条件分支
                  </Button>
                </div>
              </div>
            ) : null}

            {activeNode && (activeNode.type === 'approve' || activeNode.type === 'cc') ? (
              <div className="space-y-3">
                <FormField label="节点名称">
                  <Input
                    aria-label="节点名称"
                    value={activeNode.name}
                    onChange={(event) =>
                      mutateNode(activeNode.id, (n) => ({ ...n, name: event.target.value }))
                    }
                  />
                </FormField>
                {renderAssigneeEditor(activeNode)}
              </div>
            ) : null}

            {activeNode && activeNode.type === 'condition_gateway' ? (
              <div className="space-y-3">
                <p className="text-xs font-medium text-ink">分支条件设置（按优先级从上到下匹配）</p>
                {activeNode.branches.map((branch, idx) => (
                  <div
                    key={branch.id}
                    className="space-y-2 rounded-xl border border-line bg-muted/40 p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Input
                        aria-label={`分支 ${idx + 1} 名称`}
                        value={branch.name}
                        onChange={(event) =>
                          mutateNode(activeNode.id, (n) => {
                            if (n.type !== 'condition_gateway') return n;
                            return {
                              ...n,
                              branches: n.branches.map((b) =>
                                b.id === branch.id ? { ...b, name: event.target.value } : b,
                              ),
                            };
                          })
                        }
                      />
                      {branch.isDefault ? <StatusTag label="默认分支" tone="neutral" /> : null}
                    </div>
                    {!branch.isDefault && branch.conditionAst ? (
                      <div className="overflow-x-auto">
                        <ConditionBuilder
                          value={branch.conditionAst as ConditionValue}
                          fields={conditionFields}
                          onChange={(nextCond) =>
                            mutateNode(activeNode.id, (n) => {
                              if (n.type !== 'condition_gateway') return n;
                              return {
                                ...n,
                                branches: n.branches.map((b) =>
                                  b.id === branch.id ? { ...b, conditionAst: nextCond } : b,
                                ),
                              };
                            })
                          }
                        />
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            {activeNode && activeNode.type === 'start' ? (
              <p className="text-xs leading-5 text-ink-2">
                员工提交单据后将从「{activeNode.name}」开始流转；点击上方按钮可直接紧接插入首个审批或条件分支节点。
              </p>
            ) : null}

            {activeNode && activeNode.type !== 'start' && activeNode.type !== 'end' ? (
              <div className="border-t border-line pt-3">
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-danger hover:bg-danger/10 hover:text-danger"
                  onClick={() => setDeleteNodeConfirm(activeNode)}
                >
                  <Trash2 className="h-3.5 w-3.5" /> 删除此节点
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <FormDrawer
        open={createOpen}
        title="新建审批流"
        description="选择关联的业务单据并创建初版流程，创建后可继续在画布上增加审批与条件节点。"
        onClose={() => setCreateOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              disabled={createFlowMutation.isPending}
              onClick={() => createFlowMutation.mutate()}
            >
              {createFlowMutation.isPending ? '正在创建…' : '创建并进入编排'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="审批流名称" required>
            <Input
              aria-label="新建审批流名称"
              value={newFlowName}
              onChange={(event) => setNewFlowName(event.target.value)}
              placeholder="例如：出差审批流、请假审批流"
            />
          </FormField>
          <FormField label="绑定业务单据" required>
            <Select
              aria-label="绑定业务单据"
              value={newFlowObjectCode}
              onChange={(event) => setNewFlowObjectCode(event.target.value)}
            >
              {(objects.data ?? []).map((obj) => (
                <option key={obj.id} value={obj.code}>
                  {obj.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="唯一标识" hint="可选，留空时系统自动生成">
            <Input
              aria-label="新建流程标识"
              className="num"
              value={newFlowCode}
              onChange={(event) => setNewFlowCode(event.target.value)}
              placeholder="例如：flow_business_trip"
            />
          </FormField>
        </div>
      </FormDrawer>

      <ConfirmDialog
        open={Boolean(deleteNodeConfirm)}
        title="确认删除流程节点"
        description={
          deleteNodeConfirm
            ? `删除节点「${deleteNodeConfirm.name}」后，该节点及其分支配置将从当前草稿移除。`
            : ''
        }
        tone="danger"
        confirmLabel="确认删除"
        onClose={() => setDeleteNodeConfirm(null)}
        onConfirm={() => {
          setDeleteNodeConfirm(null);
          handleRemoveActiveNode();
        }}
      />
    </div>
  );
}
