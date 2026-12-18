import type { FlowBranch, FlowDefinition, FlowNode } from '@atlas/flow-core';

export function cloneFlowDefinition(def: FlowDefinition): FlowDefinition {
  return JSON.parse(JSON.stringify(def)) as FlowDefinition;
}

export function createBlankFlowDefinition(starterLabel = '提交申请'): FlowDefinition {
  return {
    root: {
      id: 'start',
      type: 'start',
      name: starterLabel,
      allowedStarters: { mode: 'all' },
      next: {
        id: `approve_${Date.now().toString(36).slice(-4)}`,
        type: 'approve',
        name: '部门负责人审批',
        assigneeStrategy: { type: 'direct_manager', level: 1 },
        multiMode: 'or',
        emptyStrategy: 'fallback_admin',
        next: {
          id: 'end',
          type: 'end',
          name: '审批完成',
        },
      },
    },
    settings: {
      allowWithdraw: true,
      withdrawRule: 'before_first_approve',
    },
  };
}

export function findFlowNode(node: FlowNode | undefined, nodeId: string): FlowNode | null {
  if (!node) return null;
  if (node.id === nodeId) return node;
  if (node.type === 'condition_gateway' || node.type === 'parallel_gateway') {
    for (const branch of node.branches) {
      const hit = findFlowNode(branch.next, nodeId);
      if (hit) return hit;
    }
  }
  if ('next' in node && node.next) {
    return findFlowNode(node.next, nodeId);
  }
  return null;
}

export function updateFlowNode(
  node: FlowNode,
  nodeId: string,
  updater: (target: FlowNode) => FlowNode,
): FlowNode {
  if (node.id === nodeId) {
    return updater(node);
  }
  if (node.type === 'condition_gateway' || node.type === 'parallel_gateway') {
    const nextBranches = node.branches.map((branch) => ({
      ...branch,
      next: updateFlowNode(branch.next, nodeId, updater),
    }));
    const nextAfter = node.next ? updateFlowNode(node.next, nodeId, updater) : undefined;
    return {
      ...node,
      branches: nextBranches,
      ...(nextAfter ? { next: nextAfter } : {}),
    };
  }
  if ('next' in node && node.next) {
    return {
      ...node,
      next: updateFlowNode(node.next, nodeId, updater),
    } as FlowNode;
  }
  return node;
}

export function insertFlowNodeAfter(
  root: FlowNode,
  afterNodeId: string,
  kind: 'approve' | 'cc' | 'condition_gateway',
  defaultConditionField = 'amount',
): { root: FlowNode; insertedId: string } {
  const uid = `${Date.now().toString(36).slice(-4)}${Math.floor(Math.random() * 90 + 10)}`;
  const insertedId = `${kind}_${uid}`;

  const buildNewNode = (trailing: FlowNode | undefined): FlowNode => {
    if (kind === 'cc') {
      return {
        id: insertedId,
        type: 'cc',
        name: '抄送通知',
        assigneeStrategy: { type: 'role', roleCodes: ['finance_manager'] },
        ...(trailing ? { next: trailing } : {}),
      };
    }
    if (kind === 'condition_gateway') {
      const branches: FlowBranch[] = [
        {
          id: `br_cond_${uid}`,
          name: '满足条件分支',
          priority: 1,
          conditionAst: {
            logic: 'and',
            conditions: [{ field: defaultConditionField, op: 'gt', value: 5000 }],
          },
          next: {
            id: `approve_br_${uid}`,
            type: 'approve',
            name: '总经理审批',
            assigneeStrategy: { type: 'role', roleCodes: ['general_manager'] },
            multiMode: 'or',
            emptyStrategy: 'fallback_admin',
          },
        },
        {
          id: `br_default_${uid}`,
          name: '其他情况（默认）',
          priority: 2,
          isDefault: true,
          next: {
            id: `cc_br_${uid}`,
            type: 'cc',
            name: '通知发起人',
            assigneeStrategy: { type: 'starter_self' },
          },
        },
      ];
      return {
        id: insertedId,
        type: 'condition_gateway',
        name: '条件判断',
        branches,
        ...(trailing ? { next: trailing } : {}),
      };
    }
    return {
      id: insertedId,
      type: 'approve',
      name: '新增审批节点',
      assigneeStrategy: { type: 'role', roleCodes: ['dept_manager'] },
      multiMode: 'or',
      emptyStrategy: 'fallback_admin',
      ...(trailing ? { next: trailing } : {}),
    };
  };

  const nextRoot = updateFlowNode(root, afterNodeId, (target) => {
    if (target.type === 'end') return target;
    const trailing = 'next' in target ? target.next : undefined;
    return {
      ...target,
      next: buildNewNode(trailing),
    } as FlowNode;
  });

  return { root: nextRoot, insertedId };
}

export function removeFlowNode(node: FlowNode, nodeId: string): FlowNode {
  if (node.id === nodeId) return node;
  if (node.type === 'condition_gateway' || node.type === 'parallel_gateway') {
    const nextBranches = node.branches.map((branch) => {
      if (branch.next.id === nodeId) {
        const replacement =
          'next' in branch.next && branch.next.next
            ? branch.next.next
            : ({
                id: `cc_keep_${Date.now().toString(36).slice(-4)}`,
                type: 'cc',
                name: '通知发起人',
                assigneeStrategy: { type: 'starter_self' },
              } as FlowNode);
        return { ...branch, next: replacement };
      }
      return { ...branch, next: removeFlowNode(branch.next, nodeId) };
    });
    let nextAfter = node.next;
    if (nextAfter?.id === nodeId) {
      nextAfter = 'next' in nextAfter ? nextAfter.next : undefined;
    } else if (nextAfter) {
      nextAfter = removeFlowNode(nextAfter, nodeId);
    }
    return {
      ...node,
      branches: nextBranches,
      ...(nextAfter ? { next: nextAfter } : { next: undefined }),
    };
  }
  if ('next' in node && node.next) {
    if (node.next.id === nodeId) {
      const grandchild = 'next' in node.next ? node.next.next : undefined;
      return {
        ...node,
        ...(grandchild ? { next: grandchild } : { next: undefined }),
      } as FlowNode;
    }
    return {
      ...node,
      next: removeFlowNode(node.next, nodeId),
    } as FlowNode;
  }
  return node;
}
