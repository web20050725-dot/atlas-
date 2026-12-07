import { evaluateCondition } from '@atlas/expr';
import {
  type AssigneeStrategy,
  type FlowBranch,
  type FlowDefinition,
  type FlowNode,
  type FlowValidationIssue,
} from './schema';
import { validateFlowDefinition } from './validate';

const MAX_STEPS = 500;
const MAX_DEPTH = 200;

export interface FlowSimulationContext {
  starterId: string;
  formData?: Record<string, unknown>;
  /** 纯函数注入：根据审批人策略解析候选人，模拟器不查询数据库。 */
  resolveAssignees?: (strategy: AssigneeStrategy, node: FlowNode) => string[];
  adminUserIds?: string[];
  fallbackUserId?: string;
}

export type FlowSimulationStepStatus = 'entered' | 'completed' | 'skipped' | 'blocked' | 'cc';

export interface FlowSimulationStep {
  nodeId: string;
  nodeType: FlowNode['type'];
  name: string;
  branchId?: string;
  assignees: string[];
  status: FlowSimulationStepStatus;
  reason?: string;
}

export interface FlowSimulationIssue {
  code:
    | FlowValidationIssue['code']
    | 'FLOW_NO_BRANCH'
    | 'FLOW_NO_APPROVER'
    | 'FLOW_REQUIRED_FIELD_MISSING'
    | 'FLOW_ASSIGNEE_RESOLVE_FAILED'
    | 'FLOW_SIMULATION_DEPTH'
    | 'FLOW_SIMULATION_STEP_LIMIT';
  message: string;
  nodeId?: string;
}

export interface FlowSimulationResult {
  valid: boolean;
  ended: boolean;
  steps: FlowSimulationStep[];
  issues: FlowSimulationIssue[];
}

interface SimulationState {
  steps: FlowSimulationStep[];
  issues: FlowSimulationIssue[];
  ended: boolean;
  lastApproverId: string | null;
  stepCount: number;
}

export function simulateFlow(
  definition: FlowDefinition,
  context: FlowSimulationContext,
): FlowSimulationResult {
  const validation = validateFlowDefinition(definition);
  if (!validation.valid) {
    return {
      valid: false,
      ended: false,
      steps: [],
      issues: validation.issues.map((issue) => ({
        code: issue.code,
        message: issue.message,
        ...(issue.path ? { nodeId: issue.path } : {}),
      })),
    };
  }

  const state: SimulationState = {
    steps: [],
    issues: [],
    ended: false,
    lastApproverId: null,
    stepCount: 0,
  };

  walk(definition.root, definition, context, state, 0);

  return {
    valid: state.issues.length === 0,
    ended: state.ended,
    steps: state.steps,
    issues: state.issues,
  };
}

function walk(
  node: FlowNode,
  definition: FlowDefinition,
  context: FlowSimulationContext,
  state: SimulationState,
  depth: number,
): void {
  if (state.ended) return;
  if (depth > MAX_DEPTH) {
    state.issues.push({
      code: 'FLOW_SIMULATION_DEPTH',
      message: `流程模拟超过 ${MAX_DEPTH} 层`,
      nodeId: node.id,
    });
    return;
  }
  if (state.stepCount >= MAX_STEPS) {
    state.issues.push({
      code: 'FLOW_SIMULATION_STEP_LIMIT',
      message: `流程模拟超过 ${MAX_STEPS} 步`,
      nodeId: node.id,
    });
    return;
  }
  state.stepCount += 1;

  if (node.type === 'end') {
    state.steps.push({
      nodeId: node.id,
      nodeType: node.type,
      name: node.name,
      assignees: [],
      status: 'completed',
    });
    state.ended = true;
    return;
  }

  if (node.type === 'condition_gateway' || node.type === 'parallel_gateway') {
    state.steps.push({
      nodeId: node.id,
      nodeType: node.type,
      name: node.name,
      assignees: [],
      status: 'entered',
    });
    if (node.type === 'condition_gateway') {
      const branch = selectBranch(node.branches, context.formData ?? {}, node.id, state);
      if (!branch) return;
      state.steps.push({
        nodeId: node.id,
        nodeType: node.type,
        name: node.name,
        branchId: branch.id,
        assignees: [],
        status: 'entered',
        reason: branch.name,
      });
      walk(branch.next, definition, context, state, depth + 1);
    } else {
      for (const branch of node.branches) {
        if (state.ended) break;
        state.steps.push({
          nodeId: node.id,
          nodeType: node.type,
          name: node.name,
          branchId: branch.id,
          assignees: [],
          status: 'entered',
          reason: branch.name,
        });
        walk(branch.next, definition, context, state, depth + 1);
      }
    }
    if (!state.ended && node.next) {
      walk(node.next, definition, context, state, depth + 1);
    }
    return;
  }

  if (node.type === 'start') {
    state.steps.push({
      nodeId: node.id,
      nodeType: node.type,
      name: node.name,
      assignees: [],
      status: 'entered',
    });
    if (node.next) walk(node.next, definition, context, state, depth + 1);
    return;
  }

  if (node.type === 'cc') {
    const assignees = resolveAssignees(node.assigneeStrategy, node, context, state);
    state.steps.push({
      nodeId: node.id,
      nodeType: node.type,
      name: node.name,
      assignees,
      status: 'cc',
    });
    if (node.next) walk(node.next, definition, context, state, depth + 1);
    return;
  }

  if (node.type === 'auto_action') {
    state.steps.push({
      nodeId: node.id,
      nodeType: node.type,
      name: node.name,
      assignees: [],
      status: 'entered',
    });
    if (node.next) walk(node.next, definition, context, state, depth + 1);
    return;
  }

  const assignees = resolveAssignees(node.assigneeStrategy, node, context, state);
  const emptyStrategy = node.emptyStrategy ?? 'skip';

  if (assignees.length === 0) {
    const fallbackUserId = node.fallbackUserId ?? context.fallbackUserId;
    if (emptyStrategy === 'block') {
      state.issues.push({
        code: 'FLOW_NO_APPROVER',
        message: `${node.name}没有可用审批人`,
        nodeId: node.id,
      });
      state.steps.push({
        nodeId: node.id,
        nodeType: node.type,
        name: node.name,
        assignees: [],
        status: 'blocked',
        reason: 'FLOW_NO_APPROVER',
      });
      return;
    }
    if (emptyStrategy === 'fallback_admin') {
      const admins = context.adminUserIds ?? [];
      if (admins.length === 0) {
        state.issues.push({
          code: 'FLOW_NO_APPROVER',
          message: `${node.name}没有可用审批人，且未配置管理员兜底`,
          nodeId: node.id,
        });
        state.steps.push({
          nodeId: node.id,
          nodeType: node.type,
          name: node.name,
          assignees: [],
          status: 'blocked',
          reason: 'FLOW_NO_APPROVER',
        });
        return;
      }
      assignees.push(...admins);
    } else if (emptyStrategy === 'fallback_user' && fallbackUserId) {
      assignees.push(fallbackUserId);
    } else {
      state.steps.push({
        nodeId: node.id,
        nodeType: node.type,
        name: node.name,
        assignees: [],
        status: 'skipped',
        reason: 'EMPTY_APPROVER_SKIP',
      });
      if (node.next) walk(node.next, definition, context, state, depth + 1);
      return;
    }
  }

  if (node.type === 'handle') {
    const missing = (node.requiredFields ?? []).filter((field) =>
      isEmpty(context.formData?.[field]),
    );
    if (missing.length > 0) {
      state.issues.push({
        code: 'FLOW_REQUIRED_FIELD_MISSING',
        message: `${node.name}缺少必填字段：${missing.join('、')}`,
        nodeId: node.id,
      });
      state.steps.push({
        nodeId: node.id,
        nodeType: node.type,
        name: node.name,
        assignees,
        status: 'blocked',
        reason: 'FLOW_REQUIRED_FIELD_MISSING',
      });
      return;
    }
  }

  if (
    definition.settings?.autoApproveIfSameAsStarter === true &&
    assignees.length === 1 &&
    assignees[0] === context.starterId
  ) {
    state.steps.push({
      nodeId: node.id,
      nodeType: node.type,
      name: node.name,
      assignees,
      status: 'skipped',
      reason: 'SAME_AS_STARTER',
    });
  } else if (
    definition.settings?.dedupeConsecutiveApprover === true &&
    assignees.length === 1 &&
    state.lastApproverId === assignees[0]
  ) {
    state.steps.push({
      nodeId: node.id,
      nodeType: node.type,
      name: node.name,
      assignees,
      status: 'skipped',
      reason: 'DUPLICATE_APPROVER',
    });
  } else {
    state.steps.push({
      nodeId: node.id,
      nodeType: node.type,
      name: node.name,
      assignees,
      status: 'entered',
    });
    state.lastApproverId = assignees.length === 1 ? (assignees[0] ?? null) : null;
  }

  if (node.next) walk(node.next, definition, context, state, depth + 1);
}

function selectBranch(
  branches: FlowBranch[],
  data: Record<string, unknown>,
  nodeId: string,
  state: SimulationState,
): FlowBranch | null {
  const ordered = [...branches].sort((left, right) => left.priority - right.priority);
  let fallback: FlowBranch | null = null;
  for (const branch of ordered) {
    if (branch.isDefault === true) {
      fallback ??= branch;
      continue;
    }
    try {
      if (branch.conditionAst && evaluateCondition(branch.conditionAst, data)) {
        return branch;
      }
    } catch (error) {
      state.issues.push({
        code: 'FLOW_NO_BRANCH',
        message: `分支条件求值失败：${error instanceof Error ? error.message : String(error)}`,
        nodeId,
      });
      return null;
    }
  }
  return fallback;
}

function resolveAssignees(
  strategy: AssigneeStrategy,
  node: FlowNode,
  context: FlowSimulationContext,
  state: SimulationState,
): string[] {
  if (!context.resolveAssignees) return [];
  try {
    return [...new Set(context.resolveAssignees(strategy, node))];
  } catch (error) {
    state.issues.push({
      code: 'FLOW_ASSIGNEE_RESOLVE_FAILED',
      message: `审批人解析失败：${error instanceof Error ? error.message : String(error)}`,
      nodeId: node.id,
    });
    return [];
  }
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}
