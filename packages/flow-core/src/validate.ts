import type { ConditionNode } from '@atlas/expr';
import {
  flowDefinitionSchema,
  type FlowBranch,
  type FlowDefinition,
  type FlowNode,
  type FlowValidationContext,
  type FlowValidationIssue,
  type FlowValidationResult,
} from './schema';

const MAX_DEPTH = 200;

export function validateFlowDefinition(
  input: unknown,
  context: FlowValidationContext = {},
): FlowValidationResult {
  const parsed = flowDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      issues: parsed.error.issues.map((issue) => ({
        code: 'FLOW_INVALID_STRUCTURE',
        message: issue.message,
        path: issue.path.join('.'),
      })),
    };
  }

  const definition = parsed.data as FlowDefinition;
  const issues: FlowValidationIssue[] = [];
  const nodeIds = new Set<string>();
  const branchIds = new Set<string>();
  let startCount = 0;
  let endCount = 0;

  const fieldCodes = context.fieldCodes ? new Set(context.fieldCodes) : null;
  const computedFieldCodes = context.computedFieldCodes
    ? new Set(context.computedFieldCodes)
    : null;
  const roleCodes = context.roleCodes ? new Set(context.roleCodes) : null;
  const positionIds = context.positionIds ? new Set(context.positionIds) : null;
  const gradeCodes = context.gradeCodes ? new Set(context.gradeCodes) : null;
  const orgTypeCodes = context.orgTypeCodes ? new Set(context.orgTypeCodes) : null;

  const report = (code: FlowValidationIssue['code'], message: string, path: string): void => {
    issues.push({ code, message, path });
  };

  const checkConditionFields = (condition: ConditionNode | undefined, path: string): void => {
    if (!condition || !fieldCodes) return;
    for (const field of collectConditionFields(condition)) {
      if (!field.startsWith('$') && !fieldCodes.has(field)) {
        report('FLOW_UNKNOWN_FIELD', `条件引用了不存在的字段：${field}`, path);
      }
    }
  };

  const checkStrategy = (
    node: Extract<FlowNode, { assigneeStrategy: unknown }>,
    path: string,
  ): void => {
    const strategy = node.assigneeStrategy;
    if (strategy.type === 'role' && roleCodes) {
      for (const code of strategy.roleCodes) {
        if (!roleCodes.has(code)) report('FLOW_UNKNOWN_ROLE', `引用了不存在的角色：${code}`, path);
      }
    }
    if (strategy.type === 'position' && positionIds && !positionIds.has(strategy.positionId)) {
      report('FLOW_UNKNOWN_POSITION', `引用了不存在的岗位：${strategy.positionId}`, path);
    }
    if (strategy.type === 'manager_until_grade' && gradeCodes) {
      if (!gradeCodes.has(strategy.targetGradeCode)) {
        report('FLOW_UNKNOWN_GRADE', `引用了不存在的职级：${strategy.targetGradeCode}`, path);
      }
    }
    if (strategy.type === 'org_leader' && orgTypeCodes && !orgTypeCodes.has(strategy.orgTypeCode)) {
      report('FLOW_UNKNOWN_ORG_TYPE', `引用了不存在的组织类型：${strategy.orgTypeCode}`, path);
    }
    if (
      (strategy.type === 'form_user_field' || strategy.type === 'form_org_leader') &&
      fieldCodes &&
      !fieldCodes.has(strategy.fieldCode)
    ) {
      report('FLOW_UNKNOWN_FIELD', `审批人策略引用了不存在的字段：${strategy.fieldCode}`, path);
    }
    if (
      (strategy.type === 'form_user_field' || strategy.type === 'form_org_leader') &&
      fieldCodes &&
      computedFieldCodes?.has(strategy.fieldCode)
    ) {
      report(
        'FLOW_REQUIRED_FIELD_INVALID',
        `审批人策略不能引用计算字段：${strategy.fieldCode}`,
        path,
      );
    }
  };

  const walk = (node: FlowNode, path: string, depth: number): void => {
    if (depth > MAX_DEPTH) {
      report('FLOW_DEPTH_LIMIT', `流程嵌套超过 ${MAX_DEPTH} 层`, path);
      return;
    }
    if (nodeIds.has(node.id)) {
      report('FLOW_DUPLICATE_NODE', `节点 ID 重复：${node.id}`, path);
      return;
    }
    nodeIds.add(node.id);

    if (node.type === 'start') {
      startCount += 1;
      const starters = node.allowedStarters;
      if (starters?.mode === 'roles' && roleCodes) {
        for (const code of starters.roleCodes ?? []) {
          if (!roleCodes.has(code)) {
            report(
              'FLOW_UNKNOWN_ROLE',
              `发起人范围引用了不存在的角色：${code}`,
              `${path}.allowedStarters`,
            );
          }
        }
      }
    }
    if (node.type === 'end') {
      endCount += 1;
      return;
    }

    if (node.type === 'approve' || node.type === 'handle') {
      checkStrategy(node, path);
      if (node.type === 'handle') {
        for (const field of node.requiredFields ?? []) {
          if (fieldCodes && !fieldCodes.has(field)) {
            report('FLOW_UNKNOWN_FIELD', `办理节点必填字段不存在：${field}`, path);
          }
          if (computedFieldCodes?.has(field)) {
            report('FLOW_REQUIRED_FIELD_INVALID', `办理节点必填字段不能是计算字段：${field}`, path);
          }
        }
      }
      if (node.emptyStrategy === 'fallback_user' && !node.fallbackUserId) {
        report('FLOW_INVALID_STRUCTURE', 'fallback_user 必须提供 fallbackUserId', path);
      }
    } else if (node.type === 'cc') {
      checkStrategy(node, path);
    } else if (node.type === 'condition_gateway' || node.type === 'parallel_gateway') {
      validateBranches(
        node.branches,
        path,
        report,
        branchIds,
        checkConditionFields,
        node.type === 'condition_gateway',
      );
      for (const [index, branch] of node.branches.entries()) {
        walk(branch.next, `${path}.branches[${index}].next`, depth + 1);
      }
      if (node.type === 'condition_gateway') {
        const defaultCount = node.branches.filter((branch) => branch.isDefault === true).length;
        if (node.branches.length < 2) {
          report('FLOW_INVALID_BRANCH', '条件分支至少需要 2 条分支', `${path}.branches`);
        }
        if (defaultCount !== 1) {
          report('FLOW_INVALID_BRANCH', '条件分支必须有且仅有 1 条默认分支', `${path}.branches`);
        }
      }
    }

    if (node.next) walk(node.next, `${path}.next`, depth + 1);
  };

  if (definition.root.type !== 'start') {
    report('FLOW_NO_START', '流程根节点必须是 start', 'root');
  }
  walk(definition.root, 'root', 0);

  if (startCount !== 1) {
    report('FLOW_NO_START', `流程必须有且仅有 1 个 start 节点，实际 ${startCount} 个`, 'root');
  }
  if (endCount !== 1) {
    report('FLOW_NO_END', `流程必须有且仅有 1 个 end 节点，实际 ${endCount} 个`, 'root');
  }

  return { valid: issues.length === 0, issues };
}

function validateBranches(
  branches: FlowBranch[],
  path: string,
  report: (code: FlowValidationIssue['code'], message: string, path: string) => void,
  branchIds: Set<string>,
  checkConditionFields: (condition: ConditionNode | undefined, path: string) => void,
  requireConditions: boolean,
): void {
  const priorities = new Set<number>();
  for (const [index, branch] of branches.entries()) {
    const branchPath = `${path}.branches[${index}]`;
    if (branchIds.has(branch.id)) {
      report('FLOW_INVALID_STRUCTURE', `分支 ID 重复：${branch.id}`, branchPath);
    }
    branchIds.add(branch.id);
    if (priorities.has(branch.priority)) {
      report('FLOW_INVALID_STRUCTURE', `分支优先级重复：${branch.priority}`, branchPath);
    }
    priorities.add(branch.priority);
    if (requireConditions && branch.isDefault !== true && !branch.conditionAst) {
      report('FLOW_INVALID_BRANCH', '非默认分支必须提供条件', branchPath);
    }
    checkConditionFields(branch.conditionAst, branchPath);
  }
}

function collectConditionFields(condition: ConditionNode): string[] {
  if ('logic' in condition) {
    return condition.conditions.flatMap((child) => collectConditionFields(child));
  }
  return typeof condition.field === 'string' && !condition.field.startsWith('$')
    ? [condition.field]
    : [];
}
