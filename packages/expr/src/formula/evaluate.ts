import Decimal from 'decimal.js';
import type {
  FormulaContext,
  FormulaExpression,
  FormulaNode,
  FormulaResult,
  FormulaValue,
  FormulaWarning,
} from '../types';
import { ExprError } from '../types';
import { parseFormula } from './parser';
import {
  formatLocalDate,
  getAtPath,
  isEmptyValue,
  isRecord,
  stringifyValue,
  toDate,
  toDecimal,
  truthy,
} from '../internal/value';

export function evaluateFormula(
  expression: FormulaExpression,
  context: FormulaContext = {},
): FormulaResult {
  const warnings: FormulaWarning[] = [];
  const node = typeof expression === 'string' ? parseFormula(expression) : expression;
  const value = evaluateNode(node, context, warnings);
  return { value: toFormulaValue(value), warnings };
}

export function evaluateFormulaValue(
  expression: FormulaExpression,
  context: FormulaContext = {},
): FormulaValue {
  return evaluateFormula(expression, context).value;
}

function evaluateNode(
  node: FormulaNode,
  context: FormulaContext,
  warnings: FormulaWarning[],
): unknown {
  if (!isRecord(node)) throw new ExprError('INVALID_FORMULA', '公式节点必须是对象');
  if (node.type === 'literal') {
    if (
      node.value !== null &&
      typeof node.value !== 'string' &&
      typeof node.value !== 'number' &&
      typeof node.value !== 'boolean'
    ) {
      throw new ExprError('INVALID_FORMULA', '公式字面量类型非法');
    }
    return node.value;
  }
  if (node.type === 'field') {
    if (typeof node.path !== 'string' || !node.path) {
      throw new ExprError('INVALID_FORMULA', '公式字段路径不能为空');
    }
    return resolveField(node.path, context);
  }
  if (node.type === 'call') {
    if (typeof node.name !== 'string' || !Array.isArray(node.args)) {
      throw new ExprError('INVALID_FORMULA', '公式函数节点非法');
    }
    return evaluateCall(node.name, node.args, context, warnings);
  }
  throw new ExprError('INVALID_FORMULA', '未知的公式节点类型');
}

function evaluateCall(
  name: string,
  args: FormulaNode[],
  context: FormulaContext,
  warnings: FormulaWarning[],
): unknown {
  const upper = name.toUpperCase();

  if (upper === 'IF') {
    requireArgs(name, args, 2, 3);
    const condition = evaluateNode(args[0] as FormulaNode, context, warnings);
    const branch = truthy(condition) ? args[1] : args[2];
    return branch ? evaluateNode(branch, context, warnings) : null;
  }
  if (upper === 'AND') {
    requireArgs(name, args, 1);
    for (const arg of args) {
      if (!truthy(evaluateNode(arg, context, warnings))) return false;
    }
    return true;
  }
  if (upper === 'OR') {
    requireArgs(name, args, 1);
    for (const arg of args) {
      if (truthy(evaluateNode(arg, context, warnings))) return true;
    }
    return false;
  }
  if (upper === 'COALESCE') {
    requireArgs(name, args, 1);
    for (const arg of args) {
      const value = evaluateNode(arg, context, warnings);
      if (value !== null && value !== undefined) return value;
    }
    return null;
  }

  const values = args.map((arg) => evaluateNode(arg, context, warnings));

  switch (upper) {
    case 'ADD':
      return arithmetic(name, values, warnings, (left, right) => left.plus(right));
    case 'SUB':
      requireArgs(name, values, 2, 2);
      return binaryDecimal(name, values, warnings, (left, right) => left.minus(right));
    case 'MUL':
      return arithmetic(name, values, warnings, (left, right) => left.times(right));
    case 'DIV': {
      requireArgs(name, values, 2, 2);
      const left = decimalArg(values[0], warnings);
      const right = decimalArg(values[1], warnings);
      if (!left || !right) return null;
      if (right.isZero()) {
        warnings.push({ code: 'DIV_BY_ZERO', message: 'DIV 除数为 0，结果为空' });
        return null;
      }
      return left.div(right).toString();
    }
    case 'ROUND':
      return round(name, values, warnings);
    case 'ABS': {
      requireArgs(name, values, 1, 1);
      const value = decimalArg(values[0], warnings);
      return value ? value.abs().toString() : null;
    }
    case 'MAX':
      return extreme(name, values, warnings, true);
    case 'MIN':
      return extreme(name, values, warnings, false);
    case 'SUM':
      return aggregate(name, values, warnings, 'sum');
    case 'AVG':
      return aggregate(name, values, warnings, 'avg');
    case 'COUNT':
      return aggregate(name, values, warnings, 'count');
    case 'NOT': {
      requireArgs(name, values, 1, 1);
      return !truthy(values[0]);
    }
    case 'TODAY':
      requireArgs(name, values, 0, 0);
      return resolveToday(context);
    case 'NOW':
      requireArgs(name, values, 0, 0);
      return resolveNow(context);
    case 'DATE_DIFF_DAYS':
      return dateDiff(name, values, warnings, 86_400_000);
    case 'DATE_DIFF_HOURS':
      return dateDiff(name, values, warnings, 3_600_000);
    case 'CONCAT':
      return values.map((value) => stringifyValue(value)).join('');
    case 'LEN': {
      requireArgs(name, values, 1, 1);
      return String([...stringifyValue(values[0])].length);
    }
    default:
      throw new ExprError('UNKNOWN_FUNCTION', `不支持的公式函数：${name}`);
  }
}

function requireArgs(
  name: string,
  args: readonly unknown[],
  min: number,
  max = Number.POSITIVE_INFINITY,
): void {
  if (args.length < min || args.length > max) {
    const expected = max === Number.POSITIVE_INFINITY ? `至少 ${min} 个` : `${min}-${max} 个`;
    throw new ExprError('INVALID_FORMULA', `${name} 需要 ${expected}参数`);
  }
}

function arithmetic(
  name: string,
  values: readonly unknown[],
  warnings: FormulaWarning[],
  operation: (left: Decimal, right: Decimal) => Decimal,
): string | null {
  requireArgs(name, values, 2);
  const first = decimalArg(values[0], warnings);
  if (!first) return null;
  let result = first;
  for (const value of values.slice(1)) {
    const decimal = decimalArg(value, warnings);
    if (!decimal) return null;
    result = operation(result, decimal);
  }
  return result.toString();
}

function binaryDecimal(
  name: string,
  values: readonly unknown[],
  warnings: FormulaWarning[],
  operation: (left: Decimal, right: Decimal) => Decimal,
): string | null {
  requireArgs(name, values, 2, 2);
  const left = decimalArg(values[0], warnings);
  const right = decimalArg(values[1], warnings);
  return left && right ? operation(left, right).toString() : null;
}

function decimalArg(value: unknown, warnings: FormulaWarning[]): Decimal | null {
  if (isEmptyValue(value)) return null;
  const decimal = toDecimal(value);
  if (!decimal) {
    warnings.push({ code: 'INVALID_NUMBER', message: `无法转换为数值：${stringifyValue(value)}` });
    return null;
  }
  return decimal;
}

function round(
  name: string,
  values: readonly unknown[],
  warnings: FormulaWarning[],
): string | null {
  requireArgs(name, values, 1, 2);
  const value = decimalArg(values[0], warnings);
  if (!value) return null;
  const precisionValue = values.length > 1 ? decimalArg(values[1], warnings) : new Decimal(0);
  if (!precisionValue) return null;
  const precision = precisionValue.toNumber();
  if (!Number.isInteger(precision) || precision < 0 || precision > 20) {
    warnings.push({ code: 'INVALID_ARGUMENT', message: 'ROUND 精度必须在 0-20 之间' });
    return null;
  }
  return value.toDecimalPlaces(precision, Decimal.ROUND_HALF_UP).toString();
}

function extreme(
  name: string,
  values: readonly unknown[],
  warnings: FormulaWarning[],
  maximum: boolean,
): string | null {
  requireArgs(name, values, 1);
  const decimals: Decimal[] = [];
  for (const value of values) {
    if (isEmptyValue(value)) continue;
    const decimal = decimalArg(value, warnings);
    if (!decimal) return null;
    decimals.push(decimal);
  }
  if (decimals.length === 0) return null;
  return decimals
    .reduce((left, right) =>
      maximum ? (left.gte(right) ? left : right) : left.lte(right) ? left : right,
    )
    .toString();
}

function aggregate(
  name: string,
  values: readonly unknown[],
  warnings: FormulaWarning[],
  mode: 'sum' | 'avg' | 'count',
): string | null {
  requireArgs(name, values, 1, 2);
  const source = values[0];
  const rows = Array.isArray(source) ? source : [source];
  const fieldPath = values[1];
  if (fieldPath !== undefined && typeof fieldPath !== 'string') {
    throw new ExprError('INVALID_FORMULA', `${name} 的第二个参数必须是字段名`);
  }
  const cells = fieldPath ? rows.map((row) => getAtPath(row, fieldPath)) : rows;
  const present = cells.filter((cell) => !isEmptyValue(cell));

  if (mode === 'count') return String(present.length);

  const decimals: Decimal[] = [];
  for (const cell of present) {
    const decimal = decimalArg(cell, warnings);
    if (!decimal) return null;
    decimals.push(decimal);
  }
  if (mode === 'sum') {
    return decimals.reduce((sum, value) => sum.plus(value), new Decimal(0)).toString();
  }
  if (decimals.length === 0) {
    warnings.push({ code: 'EMPTY_AGGREGATE', message: 'AVG 没有可计算的数值' });
    return null;
  }
  return decimals
    .reduce((sum, value) => sum.plus(value), new Decimal(0))
    .div(decimals.length)
    .toString();
}

function dateDiff(
  name: string,
  values: readonly unknown[],
  warnings: FormulaWarning[],
  unitMs: number,
): string | null {
  requireArgs(name, values, 2, 2);
  const left = toDate(values[0]);
  const right = toDate(values[1]);
  if (!left || !right) {
    warnings.push({ code: 'INVALID_DATE', message: `${name} 日期参数非法` });
    return null;
  }
  return new Decimal(left.getTime() - right.getTime()).div(unitMs).toString();
}

function resolveToday(context: FormulaContext): string {
  if (context.today) return context.today;
  const date = toDate(context.now) ?? new Date();
  return formatLocalDate(date);
}

function resolveNow(context: FormulaContext): string {
  return (toDate(context.now) ?? new Date()).toISOString();
}

function resolveField(path: string, context: FormulaContext): unknown {
  if (path.startsWith('$')) {
    const [root, ...rest] = path.split('.');
    const variables = context.variables ?? {};
    const base = variables[root ?? ''];
    return rest.length > 0 ? getAtPath(base, rest.join('.')) : base;
  }
  const dataValue = getAtPath(context.data ?? {}, path);
  if (dataValue !== undefined) return dataValue;
  return getAtPath(context.subtables ?? {}, path);
}

function toFormulaValue(value: unknown): FormulaValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Decimal) return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value) || isRecord(value)) return stringifyValue(value);
  return String(value);
}
