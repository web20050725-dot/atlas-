import type { ConditionContext, ConditionNode, FieldCondition, LogicCondition } from './types';
import { ExprError } from './types';
import {
  compareValues,
  formatLocalDate,
  getAtPath,
  isEmptyValue,
  isRecord,
  looseEquals,
  normalizeOrgPath,
  stringifyValue,
} from './internal/value';

const MAX_CONDITION_DEPTH = 50;

export function evaluateCondition(
  node: ConditionNode,
  data: Record<string, unknown> = {},
  context: ConditionContext = {},
): boolean {
  return evaluateNode(node, data, context, 0);
}

function evaluateNode(
  node: ConditionNode,
  data: Record<string, unknown>,
  context: ConditionContext,
  depth: number,
): boolean {
  if (depth > MAX_CONDITION_DEPTH) {
    throw new ExprError('CONDITION_TOO_DEEP', '条件 AST 嵌套过深');
  }
  if (!isRecord(node)) {
    throw new ExprError('INVALID_CONDITION', '条件节点必须是对象');
  }

  if ('logic' in node) {
    const logicNode = node as unknown as LogicCondition;
    if (
      (logicNode.logic !== 'and' && logicNode.logic !== 'or') ||
      !Array.isArray(logicNode.conditions)
    ) {
      throw new ExprError('INVALID_CONDITION', '逻辑条件必须包含 and/or 与 conditions 数组');
    }
    if (logicNode.logic === 'and') {
      return logicNode.conditions.every((child) => evaluateNode(child, data, context, depth + 1));
    }
    return logicNode.conditions.some((child) => evaluateNode(child, data, context, depth + 1));
  }

  const condition = node as unknown as FieldCondition;
  if (typeof condition.field !== 'string' || !condition.field) {
    throw new ExprError('INVALID_CONDITION', '条件字段不能为空');
  }
  if (typeof condition.op !== 'string') {
    throw new ExprError('INVALID_CONDITION', '条件运算符不能为空');
  }

  const actual = resolveValue(condition.field, data, context);
  const expected =
    typeof condition.valueField === 'string' && condition.valueField
      ? resolveValue(condition.valueField, data, context)
      : condition.value;

  switch (condition.op) {
    case 'eq':
      return looseEquals(actual, expected);
    case 'neq':
      return !looseEquals(actual, expected);
    case 'gt': {
      const compared = compareValues(actual, expected);
      return compared !== null && compared > 0;
    }
    case 'gte': {
      const compared = compareValues(actual, expected);
      return compared !== null && compared >= 0;
    }
    case 'lt': {
      const compared = compareValues(actual, expected);
      return compared !== null && compared < 0;
    }
    case 'lte': {
      const compared = compareValues(actual, expected);
      return compared !== null && compared <= 0;
    }
    case 'in':
      return Array.isArray(expected) && expected.some((item) => looseEquals(actual, item));
    case 'not_in':
      return !Array.isArray(expected) || !expected.some((item) => looseEquals(actual, item));
    case 'contains':
      return contains(actual, expected);
    case 'starts_with':
      return typeof actual === 'string' && actual.startsWith(stringifyValue(expected));
    case 'is_empty':
      return isEmptyValue(actual);
    case 'is_not_empty':
      return !isEmptyValue(actual);
    case 'between': {
      if (!Array.isArray(expected) || expected.length < 2) return false;
      const lower = compareValues(actual, expected[0]);
      const upper = compareValues(actual, expected[1]);
      return lower !== null && upper !== null && lower >= 0 && upper <= 0;
    }
    case 'in_org_subtree':
      return inOrgSubtree(actual, expected, data, context);
    default:
      throw new ExprError('UNKNOWN_OPERATOR', `不支持的条件运算符：${condition.op}`);
  }
}

function contains(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(actual)) return actual.some((item) => looseEquals(item, expected));
  if (typeof actual === 'string') return actual.includes(stringifyValue(expected));
  return false;
}

function resolveValue(
  path: string,
  data: Record<string, unknown>,
  context: ConditionContext,
): unknown {
  const [root, ...rest] = path.split('.');
  const restPath = rest.join('.');
  let base: unknown;

  switch (root) {
    case '$currentUser':
      base = context.currentUser;
      break;
    case '$currentOrg':
      base = context.currentOrg;
      break;
    case '$today':
      base = context.today ?? formatLocalDate(new Date());
      break;
    case '$now':
      base = context.now ?? new Date();
      break;
    default:
      return getAtPath(data, path);
  }

  return restPath ? getAtPath(base, restPath) : base;
}

function orgPath(value: unknown, context: ConditionContext): string | null {
  if (typeof value === 'string') {
    const mapped = context.orgPaths?.[value];
    return normalizeOrgPath(mapped ?? value);
  }
  if (isRecord(value)) {
    if (typeof value.path === 'string') return normalizeOrgPath(value.path);
    if (typeof value.id === 'string') {
      const mapped = context.orgPaths?.[value.id];
      return mapped ? normalizeOrgPath(mapped) : normalizeOrgPath(value.id);
    }
  }
  return null;
}

function orgId(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (isRecord(value) && typeof value.id === 'string') return value.id;
  return null;
}

function inOrgSubtree(
  actual: unknown,
  expected: unknown,
  data: Record<string, unknown>,
  context: ConditionContext,
): boolean {
  const candidates = Array.isArray(actual) ? actual : [actual];
  const rawAncestors = Array.isArray(expected) ? expected : [expected ?? '$currentOrg.path'];

  return rawAncestors.some((rawAncestor) => {
    const ancestor =
      typeof rawAncestor === 'string' && rawAncestor.startsWith('$')
        ? resolveValue(rawAncestor, data, context)
        : rawAncestor;
    const ancestorPath = orgPath(ancestor, context);
    const ancestorId = orgId(ancestor);

    return candidates.some((candidate) => {
      const candidatePath = orgPath(candidate, context);
      if (ancestorPath && candidatePath) {
        return candidatePath === ancestorPath || candidatePath.startsWith(`${ancestorPath}.`);
      }
      return ancestorId !== null && orgId(candidate) === ancestorId;
    });
  });
}
