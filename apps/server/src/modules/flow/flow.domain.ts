import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { evaluateCondition } from '@atlas/expr';
import type { FlowBranch, FlowDefinition, FlowNode } from '@atlas/flow-core';

export interface FlowEnteredNode {
  nodeId: string;
  nodeName: string;
  nodeType: FlowNode['type'];
  stack: string[];
  enteredAt: string;
}

export interface FlowAddSignGroup {
  mode: 'before' | 'after';
  originalTaskId: string;
  parentTaskId: string;
  taskIds: string[];
  remaining: number;
}

export interface FlowRuntimeState {
  stack: string[];
  entered: FlowEnteredNode[];
  lastApprovedUserIds: string[];
  lastApprovalNodeId: string | null;
  addSigns: Record<string, FlowAddSignGroup>;
  branchChoices: Record<string, string>;
}

export function emptyRuntimeState(): FlowRuntimeState {
  return {
    stack: [],
    entered: [],
    lastApprovedUserIds: [],
    lastApprovalNodeId: null,
    addSigns: {},
    branchChoices: {},
  };
}

export function readRuntimeState(value: unknown): FlowRuntimeState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyRuntimeState();
  const raw = value as Record<string, unknown>;
  return {
    stack: Array.isArray(raw.stack)
      ? raw.stack.filter((item): item is string => typeof item === 'string')
      : [],
    entered: Array.isArray(raw.entered)
      ? raw.entered
          .filter(
            (item): item is FlowEnteredNode =>
              Boolean(item) &&
              typeof item === 'object' &&
              typeof (item as FlowEnteredNode).nodeId === 'string' &&
              typeof (item as FlowEnteredNode).nodeName === 'string' &&
              typeof (item as FlowEnteredNode).nodeType === 'string',
          )
          .map((item) => ({
            ...item,
            stack: Array.isArray(item.stack) ? item.stack : [],
          }))
      : [],
    lastApprovedUserIds: Array.isArray(raw.lastApprovedUserIds)
      ? raw.lastApprovedUserIds.filter((item): item is string => typeof item === 'string')
      : [],
    lastApprovalNodeId: typeof raw.lastApprovalNodeId === 'string' ? raw.lastApprovalNodeId : null,
    addSigns:
      raw.addSigns && typeof raw.addSigns === 'object' && !Array.isArray(raw.addSigns)
        ? (raw.addSigns as Record<string, FlowAddSignGroup>)
        : {},
    branchChoices:
      raw.branchChoices &&
      typeof raw.branchChoices === 'object' &&
      !Array.isArray(raw.branchChoices)
        ? (raw.branchChoices as Record<string, string>)
        : {},
  };
}

export function findNode(root: FlowNode, nodeId: string): FlowNode | null {
  const seen = new Set<string>();
  let current: FlowNode | undefined = root;
  while (current) {
    if (seen.has(current.id)) return null;
    seen.add(current.id);
    if (current.id === nodeId) return current;
    if ('branches' in current) {
      for (const branch of current.branches) {
        const found = findNode(branch.next, nodeId);
        if (found) return found;
      }
    }
    current = 'next' in current ? current.next : undefined;
  }
  return null;
}

export function selectBranch(
  node: Extract<FlowNode, { type: 'condition_gateway' }>,
  data: Record<string, unknown>,
  context: {
    currentUser?: { id: string; name: string };
    currentOrg?: { id: string };
    today: string;
    now: string;
  },
): FlowBranch {
  const ordered = [...node.branches].sort((left, right) => left.priority - right.priority);
  for (const branch of ordered) {
    if (branch.isDefault) continue;
    if (!branch.conditionAst) continue;
    try {
      if (evaluateCondition(branch.conditionAst, data, context)) return branch;
    } catch (error) {
      throw new AppException(
        ERROR_CODES.CFG_VALIDATION_FAILED,
        `流程分支「${branch.name}」条件求值失败：${
          error instanceof Error ? error.message : '未知错误'
        }`,
        500,
        { nodeId: node.id, branchId: branch.id },
      );
    }
  }
  const fallback = ordered.find((branch) => branch.isDefault);
  if (!fallback) {
    throw new AppException(ERROR_CODES.CFG_VALIDATION_FAILED, '条件分支缺少默认分支', 500, {
      nodeId: node.id,
    });
  }
  return fallback;
}

export function asFlowDefinition(value: unknown): FlowDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppException(ERROR_CODES.CFG_VALIDATION_FAILED, '流程定义结构不合法', 500);
  }
  return value as FlowDefinition;
}

export function isApprovalNode(node: FlowNode): node is Extract<FlowNode, { type: 'approve' }> {
  return node.type === 'approve';
}

export function isWorkNode(
  node: FlowNode | null,
): node is Extract<FlowNode, { type: 'approve' | 'handle' }> {
  return Boolean(node && (node.type === 'approve' || node.type === 'handle'));
}

export function uniqueUserIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter(Boolean))];
}
