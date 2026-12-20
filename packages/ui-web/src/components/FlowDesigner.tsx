import { useMemo } from 'react';
import type {
  AssigneeStrategy,
  FlowBranch,
  FlowDefinition,
  FlowNode,
  FlowNodeType,
} from '@atlas/flow-core';
import { GitCompareArrows, Workflow } from 'lucide-react';
import { cn } from '../lib/cn';
import { conditionSummary } from '../lib/condition';

export type FlowDiffStatus = 'added' | 'removed' | 'changed' | 'same';

export interface FlowDesignerProps {
  definition: FlowDefinition;
  diff?: Record<string, FlowDiffStatus>;
  selectedId?: string;
  onSelect?: (nodeId: string) => void;
  fieldLabels?: Record<string, string>;
  className?: string;
}

const nodeTypeLabel: Record<FlowNodeType, string> = {
  start: '发起',
  approve: '审批',
  handle: '办理',
  cc: '抄送',
  condition_gateway: '条件分支',
  parallel_gateway: '并行分支',
  auto_action: '自动动作',
  end: '结束',
};

const diffClass: Record<FlowDiffStatus, string> = {
  added: 'border-success ring-1 ring-success/30',
  removed: 'border-danger ring-1 ring-danger/30 opacity-70',
  changed: 'border-warning ring-1 ring-warning/30',
  same: 'border-line',
};

const diffLabel: Record<FlowDiffStatus, string> = {
  added: '新增',
  removed: '删除',
  changed: '变更',
  same: '',
};

const ROLE_NAME_MAP: Record<string, string> = {
  super_admin: '超级管理员',
  config_admin: '配置管理员',
  general_manager: '总经理',
  finance_manager: '财务经理',
  dept_manager: '部门负责人',
  employee: '普通员工',
  warehouse_keeper: '仓库管理员',
  sales_rep: '销售专员',
  sales_manager: '销售经理',
  hr_admin: '人事管理员',
  hr_supervisor: '考勤主管',
  hr_employee: '员工',
};

function formatRoleLabel(code: string): string {
  return ROLE_NAME_MAP[code] ?? code;
}

function assigneeSummary(strategy: AssigneeStrategy | undefined): string {
  if (!strategy) return '未配置处理人';
  switch (strategy.type) {
    case 'users':
      return `指定 ${strategy.userIds.length} 人`;
    case 'role':
      return `角色 ${strategy.roleCodes.map(formatRoleLabel).join('、')}`;
    case 'position':
      return `岗位（${strategy.scope === 'all' ? '全公司' : strategy.scope === 'starter_org' ? '发起人组织' : '发起人工厂'}）`;
    case 'direct_manager':
      return `直属上级 ${strategy.level} 级`;
    case 'manager_until_grade':
      return `逐级上级至职级 ${strategy.targetGradeCode}`;
    case 'org_leader':
      return `组织负责人（${strategy.orgTypeCode}）`;
    case 'form_user_field':
      return `表单人员字段 ${strategy.fieldCode}`;
    case 'form_org_leader':
      return `表单组织负责人 ${strategy.fieldCode}`;
    case 'starter_self':
      return '发起人本人';
    case 'starter_choose':
      return strategy.multiple ? '发起时多选' : '发起时选择';
    default:
      return '未知策略';
  }
}

function branchSummary(branch: FlowBranch, labels: Record<string, string>): string {
  if (branch.isDefault) return `${branch.name}（默认）`;
  if (!branch.conditionAst) return branch.name;
  return `${branch.name}：${conditionSummary(branch.conditionAst, labels)}`;
}

function FlowNodeCard({
  node,
  diff,
  selected,
  onSelect,
  fieldLabels,
}: {
  node: FlowNode;
  diff: FlowDiffStatus;
  selected: boolean;
  onSelect?: (nodeId: string) => void;
  fieldLabels: Record<string, string>;
}) {
  const detail =
    node.type === 'approve' || node.type === 'handle' || node.type === 'cc'
      ? assigneeSummary(node.assigneeStrategy)
      : node.type === 'condition_gateway' || node.type === 'parallel_gateway'
        ? `${node.branches.length} 个分支`
        : node.type === 'start'
          ? node.allowedStarters?.mode === 'all'
            ? '全员可发起'
            : '指定范围可发起'
          : '';
  const diffText = diffLabel[diff];

  return (
    <button
      type="button"
      onClick={onSelect ? () => onSelect(node.id) : undefined}
      aria-pressed={selected}
      className={cn(
        'relative min-w-48 max-w-64 rounded-[12px] border bg-white/90 p-3.5 text-left shadow-card transition-shadow hover:shadow-lg dark:bg-surface',
        diffClass[diff],
        selected ? 'ring-2 ring-primary' : undefined,
        onSelect ? 'cursor-pointer' : 'cursor-default',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium tracking-wide text-ink-3">
          {nodeTypeLabel[node.type]}
        </span>
        {diffText ? (
          <span
            className={cn(
              'shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium leading-4',
              diff === 'added'
                ? 'bg-success text-white'
                : diff === 'removed'
                  ? 'bg-danger text-white'
                  : 'bg-warning text-white',
            )}
          >
            {diffText}
          </span>
        ) : null}
      </div>
      <p className="mt-1 truncate text-sm font-semibold text-ink">{node.name}</p>
      {detail ? <p className="mt-1 line-clamp-2 text-xs leading-4 text-ink-2">{detail}</p> : null}
      {node.type === 'condition_gateway' || node.type === 'parallel_gateway' ? (
        <p className="mt-1 line-clamp-2 text-xs leading-4 text-ink-3">
          {node.branches.map((branch) => branchSummary(branch, fieldLabels)).join(' / ')}
        </p>
      ) : null}
    </button>
  );
}

function Connector() {
  return <div aria-hidden="true" className="h-6 w-px bg-line" />;
}

function FlowTree({
  node,
  visited,
  path,
  diff,
  selectedId,
  onSelect,
  fieldLabels,
}: {
  node: FlowNode;
  visited: Set<string>;
  path: string;
  diff: Record<string, FlowDiffStatus>;
  selectedId?: string;
  onSelect?: (nodeId: string) => void;
  fieldLabels: Record<string, string>;
}) {
  if (visited.has(node.id)) {
    return (
      <div className="rounded-control border border-dashed border-warning/50 px-3 py-2 text-xs text-warning">
        检测到循环引用：{node.name}
      </div>
    );
  }
  const nextVisited = new Set(visited);
  nextVisited.add(node.id);
  const nodeDiff = diff[node.id] ?? 'same';
  const nextNode = node.type === 'end' ? undefined : node.next;

  return (
    <div className="flex flex-col items-center">
      <FlowNodeCard
        node={node}
        diff={nodeDiff}
        selected={selectedId === node.id}
        onSelect={onSelect}
        fieldLabels={fieldLabels}
      />
      {node.type === 'condition_gateway' || node.type === 'parallel_gateway' ? (
        <div className="mt-1 flex w-full items-start justify-center gap-4 overflow-x-auto pb-2">
          {node.branches.map((branch) => (
            <div key={`${path}-${branch.id}`} className="flex min-w-48 flex-col items-center">
              <Connector />
              <div className="mb-1 max-w-60 rounded-[6px] border border-line bg-white/80 px-2.5 py-1 text-center text-xs leading-4 text-ink-2 dark:bg-muted">
                {branchSummary(branch, fieldLabels)}
              </div>
              <FlowTree
                node={branch.next}
                visited={nextVisited}
                path={`${path}-${branch.id}`}
                diff={diff}
                selectedId={selectedId}
                onSelect={onSelect}
                fieldLabels={fieldLabels}
              />
            </div>
          ))}
          {nextNode ? (
            <div className="flex min-w-48 flex-col items-center">
              <Connector />
              <div className="mb-1 rounded-[6px] border border-line bg-white/80 px-2.5 py-1 text-xs leading-4 text-ink-2 dark:bg-muted">
                继续
              </div>
              <FlowTree
                node={nextNode}
                visited={nextVisited}
                path={`${path}-next`}
                diff={diff}
                selectedId={selectedId}
                onSelect={onSelect}
                fieldLabels={fieldLabels}
              />
            </div>
          ) : null}
        </div>
      ) : nextNode ? (
        <>
          <Connector />
          <FlowTree
            node={nextNode}
            visited={nextVisited}
            path={`${path}-next`}
            diff={diff}
            selectedId={selectedId}
            onSelect={onSelect}
            fieldLabels={fieldLabels}
          />
        </>
      ) : null}
    </div>
  );
}

function nodeSignature(node: FlowNode): string {
  const clone = { ...node } as Record<string, unknown>;
  delete clone.next;
  if (Array.isArray(clone.branches)) {
    clone.branches = clone.branches.map((branch) => {
      if (!branch || typeof branch !== 'object') return branch;
      const copy = { ...(branch as Record<string, unknown>) };
      delete copy.next;
      return copy;
    });
  }
  return JSON.stringify(clone);
}

function collectNodes(root: FlowNode): Map<string, FlowNode> {
  const map = new Map<string, FlowNode>();
  const walk = (node: FlowNode, seen: Set<string>): void => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    map.set(node.id, node);
    if (node.type === 'condition_gateway' || node.type === 'parallel_gateway') {
      for (const branch of node.branches) walk(branch.next, seen);
    }
    if (node.type !== 'end' && node.next) walk(node.next, seen);
  };
  walk(root, new Set());
  return map;
}

export function diffFlowDefinitions(
  before: FlowDefinition,
  after: FlowDefinition,
): Record<string, FlowDiffStatus> {
  const beforeNodes = collectNodes(before.root);
  const afterNodes = collectNodes(after.root);
  const ids = new Set([...beforeNodes.keys(), ...afterNodes.keys()]);
  const result: Record<string, FlowDiffStatus> = {};
  for (const id of ids) {
    const beforeNode = beforeNodes.get(id);
    const afterNode = afterNodes.get(id);
    if (!beforeNode) result[id] = 'added';
    else if (!afterNode) result[id] = 'removed';
    else if (nodeSignature(beforeNode) !== nodeSignature(afterNode)) result[id] = 'changed';
    else result[id] = 'same';
  }
  return result;
}

/** 树形审批流设计器；节点坐标由树形布局自动生成，不维护手写 x/y。 */
export function FlowDesigner({
  definition,
  diff = {},
  selectedId,
  onSelect,
  fieldLabels = {},
  className,
}: FlowDesignerProps) {
  return (
    <div className={cn('overflow-auto rounded-[14px] border border-line/80 bg-canvas/70 p-5', className)}>
      <FlowTree
        node={definition.root}
        visited={new Set()}
        path="root"
        diff={diff}
        selectedId={selectedId}
        onSelect={onSelect}
        fieldLabels={fieldLabels}
      />
    </div>
  );
}

export interface FlowDiffViewProps {
  before: FlowDefinition;
  after: FlowDefinition;
  fieldLabels?: Record<string, string>;
  className?: string;
}

/** 审批流版本对比：左右两棵树 + 逐节点新增/删除/变更标记。 */
export function FlowDiffView({ before, after, fieldLabels = {}, className }: FlowDiffViewProps) {
  const diff = useMemo(() => diffFlowDefinitions(before, after), [after, before]);
  const counts = useMemo(() => {
    return Object.values(diff).reduce(
      (acc, status) => {
        acc[status] += 1;
        return acc;
      },
      { added: 0, removed: 0, changed: 0, same: 0 },
    );
  }, [diff]);

  return (
    <div className={cn('space-y-3', className)}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
        <GitCompareArrows aria-hidden="true" className="h-4 w-4 text-ink-3" />
        <span>版本对比</span>
        <span className="shrink-0 whitespace-nowrap rounded-full bg-success/10 px-2 py-0.5 text-success">
          新增 {counts.added}
        </span>
        <span className="shrink-0 whitespace-nowrap rounded-full bg-danger/10 px-2 py-0.5 text-danger">
          删除 {counts.removed}
        </span>
        <span className="shrink-0 whitespace-nowrap rounded-full bg-warning/10 px-2 py-0.5 text-warning">
          变更 {counts.changed}
        </span>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-sm font-medium text-ink">
            <Workflow aria-hidden="true" className="h-4 w-4 text-ink-3" />
            变更前
          </h3>
          <FlowDesigner definition={before} diff={diff} fieldLabels={fieldLabels} />
        </section>
        <section className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-sm font-medium text-ink">
            <Workflow aria-hidden="true" className="h-4 w-4 text-ink-3" />
            变更后
          </h3>
          <FlowDesigner definition={after} diff={diff} fieldLabels={fieldLabels} />
        </section>
      </div>
    </div>
  );
}
