import type { ConditionNode, ConditionOperator, FieldCondition, LogicCondition } from '@atlas/expr';

export const OPERATOR_LABELS: Record<ConditionOperator, string> = {
  eq: '等于',
  neq: '不等于',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  in: '属于',
  not_in: '不属于',
  contains: '包含',
  starts_with: '开头是',
  is_empty: '为空',
  is_not_empty: '不为空',
  between: '介于',
  in_org_subtree: '属于组织子树',
};

export const NO_VALUE_OPERATORS: ReadonlySet<ConditionOperator> = new Set([
  'is_empty',
  'is_not_empty',
]);

export type ConditionFieldType = 'text' | 'number' | 'date' | 'select' | 'boolean' | 'org';

export interface ConditionFieldOption {
  value: string;
  label: string;
  type?: ConditionFieldType;
  options?: Array<{ value: string; label: string }>;
}

export function isLogicCondition(node: ConditionNode): node is LogicCondition {
  return 'logic' in node;
}

export function normalizeConditionRoot(value: ConditionNode): LogicCondition {
  return isLogicCondition(value) ? value : { logic: 'and', conditions: [value] };
}

export function operatorsForField(type: ConditionFieldType | undefined): ConditionOperator[] {
  switch (type) {
    case 'number':
    case 'date':
      return ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_empty', 'is_not_empty'];
    case 'text':
      return ['eq', 'neq', 'contains', 'starts_with', 'in', 'not_in', 'is_empty', 'is_not_empty'];
    case 'select':
    case 'boolean':
      return ['eq', 'neq', 'in', 'not_in', 'is_empty', 'is_not_empty'];
    case 'org':
      return ['eq', 'neq', 'in_org_subtree', 'is_empty', 'is_not_empty'];
    default:
      return [
        'eq',
        'neq',
        'gt',
        'gte',
        'lt',
        'lte',
        'contains',
        'starts_with',
        'in',
        'not_in',
        'between',
        'is_empty',
        'is_not_empty',
      ];
  }
}

export function conditionSummary(node: ConditionNode, labels: Record<string, string> = {}): string {
  if (isLogicCondition(node)) {
    if (node.conditions.length === 0) return '（空条件）';
    const joiner = node.logic === 'and' ? ' 且 ' : ' 或 ';
    return node.conditions.map((child) => conditionSummary(child, labels)).join(joiner);
  }
  const field = labels[node.field] ?? node.field;
  const operator = OPERATOR_LABELS[node.op] ?? node.op;
  if (NO_VALUE_OPERATORS.has(node.op)) return `${field} ${operator}`;
  if (Array.isArray(node.value)) return `${field} ${operator} ${node.value.join(' ~ ')}`;
  return `${field} ${operator} ${String(node.value ?? '')}`;
}

export function createFieldCondition(
  field: string,
  operator: ConditionOperator = 'eq',
): FieldCondition {
  return { field, op: operator };
}
