export type ConditionOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'not_in'
  | 'contains'
  | 'starts_with'
  | 'is_empty'
  | 'is_not_empty'
  | 'between'
  | 'in_org_subtree';

export interface LogicCondition {
  logic: 'and' | 'or';
  conditions: ConditionNode[];
}

export interface FieldCondition {
  op: ConditionOperator;
  field: string;
  value?: unknown;
  /** 第二个比较字段路径：存在时取该字段值替代 value，用于跨字段比较（如开票金额 > 合同金额）。 */
  valueField?: string;
}

export type ConditionNode = LogicCondition | FieldCondition;

export interface ConditionContext {
  currentUser?: unknown;
  currentOrg?: unknown;
  /** 默认本地日期 YYYY-MM-DD；测试可注入。 */
  today?: string;
  /** ISO 字符串或 Date；测试可注入。 */
  now?: string | Date;
  /** 组织 id -> ltree path，用于 in_org_subtree。 */
  orgPaths?: Record<string, string>;
}

export type FormulaValue = string | number | boolean | null;

export type FormulaNode =
  | { type: 'literal'; value: FormulaValue }
  | { type: 'field'; path: string }
  | { type: 'call'; name: string; args: FormulaNode[] };

export type FormulaExpression = FormulaNode | string;

export interface FormulaContext {
  data?: Record<string, unknown>;
  subtables?: Record<string, unknown[]>;
  /** $currentUser / $currentOrg 等显式变量。 */
  variables?: Record<string, unknown>;
  today?: string;
  now?: string | Date;
}

export interface FormulaWarning {
  code: 'DIV_BY_ZERO' | 'INVALID_NUMBER' | 'INVALID_DATE' | 'INVALID_ARGUMENT' | 'EMPTY_AGGREGATE';
  message: string;
}

export interface FormulaResult {
  value: FormulaValue;
  warnings: FormulaWarning[];
}

export class ExprError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ExprError';
    this.code = code;
  }
}
