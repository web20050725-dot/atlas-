import Decimal from 'decimal.js';
import {
  evaluateCondition,
  evaluateFormula,
  type ConditionContext,
  type FormulaExpression,
} from '@atlas/expr';
import {
  COMPUTED_FIELD_TYPES,
  type ComputedFieldType,
  type FieldDefinition,
  type FormData,
  type FormError,
  type FormSchema,
  type FormState,
  type FormStateResult,
  type FormValidationResult,
  type FormWarning,
  type RuleEffect,
  type SubtableData,
} from './schema';

const MAX_RULE_PASSES = 5;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface FormRuntimeContext extends ConditionContext {
  /** 公式变量，如当前租户、关联记录等。 */
  variables?: Record<string, unknown>;
}

export function resolveFormState(
  schema: FormSchema,
  data: FormData = {},
  subtables: SubtableData = {},
  context: FormRuntimeContext = {},
): FormStateResult {
  const workingData: FormData = { ...data };
  const workingSubtables: SubtableData = Object.fromEntries(
    Object.entries(subtables).map(([code, rows]) => [code, rows.map((row) => ({ ...row }))]),
  );
  const fields: Record<string, FormState> = {};
  const warnings: FormWarning[] = [];

  for (const field of schema.fields) {
    fields[field.code] = {
      visible: field.hidden !== true,
      required: field.required === true,
      readonly: isComputed(field),
      value: workingData[field.code],
    };
  }

  computeDerivedFields(schema, workingData, workingSubtables, context, warnings);

  let changed = true;
  for (let pass = 0; pass < MAX_RULE_PASSES && changed; pass += 1) {
    changed = false;
    for (const rule of schema.rules ?? []) {
      let matched = false;
      try {
        matched = evaluateCondition(rule.when, workingData, context);
      } catch (error) {
        warnings.push({
          code: 'RULE_CONDITION_FAILED',
          ruleId: rule.id,
          message: error instanceof Error ? error.message : '规则条件求值失败',
        });
        continue;
      }
      if (!matched) continue;

      for (const effect of rule.effects) {
        changed = applyEffect(effect, rule.id, fields, workingData, context, warnings) || changed;
      }
    }

    if (computeDerivedFields(schema, workingData, workingSubtables, context, warnings)) {
      changed = true;
    }
  }

  if (changed) {
    warnings.push({
      code: 'RULE_MAX_ITERATIONS',
      message: `联动规则在 ${MAX_RULE_PASSES} 轮内未收敛，已使用最后结果`,
    });
  }

  for (const field of schema.fields) {
    const state = fields[field.code];
    if (state) {
      state.value = workingData[field.code];
      if (isComputed(field)) state.readonly = true;
    }
  }

  return { data: workingData, subtables: workingSubtables, fields, warnings };
}

export function validateForm(
  schema: FormSchema,
  data: FormData = {},
  subtables: SubtableData = {},
  context: FormRuntimeContext = {},
): FormValidationResult {
  const state = resolveFormState(schema, data, subtables, context);
  const errors: FormError[] = [];

  for (const field of schema.fields) {
    const fieldState = state.fields[field.code];
    if (!fieldState?.visible) continue;
    const value = state.data[field.code];
    if (fieldState.required && isEmptyValue(value)) {
      errors.push({ code: 'REQUIRED', field: field.code, message: `${field.name}不能为空` });
      continue;
    }
    if (isEmptyValue(value) || isComputed(field)) continue;
    validateFieldValue(field, value, errors);
  }

  for (const subtable of schema.subtables ?? []) {
    const rows = state.subtables[subtable.code] ?? [];
    if (subtable.minRows !== undefined && rows.length < subtable.minRows) {
      errors.push({
        code: 'SUBTABLE_MIN_ROWS',
        field: subtable.code,
        subtable: subtable.code,
        message: `${subtable.name}至少需要 ${subtable.minRows} 行`,
      });
    }
    if (subtable.maxRows !== undefined && rows.length > subtable.maxRows) {
      errors.push({
        code: 'SUBTABLE_MAX_ROWS',
        field: subtable.code,
        subtable: subtable.code,
        message: `${subtable.name}最多允许 ${subtable.maxRows} 行`,
      });
    }
    for (const [rowIndex, row] of rows.entries()) {
      for (const field of subtable.fields) {
        const value = row[field.code];
        if (field.required === true && isEmptyValue(value)) {
          errors.push({
            code: 'REQUIRED',
            field: field.code,
            subtable: subtable.code,
            rowIndex,
            message: `${subtable.name}第 ${rowIndex + 1} 行「${field.name}」不能为空`,
          });
          continue;
        }
        if (isEmptyValue(value) || isComputed(field)) continue;
        validateFieldValue(field, value, errors, subtable.code, rowIndex);
      }
    }
  }

  return { ...state, valid: errors.length === 0, errors };
}

export function validateFieldValue(
  field: FieldDefinition,
  value: unknown,
  errors: FormError[] = [],
  subtable?: string,
  rowIndex?: number,
): FormError[] {
  const push = (code: FormError['code'], message: string): void => {
    errors.push({ code, field: field.code, message, subtable, rowIndex });
  };
  const config = field.config ?? {};

  switch (field.type) {
    case 'text':
    case 'textarea': {
      if (typeof value !== 'string') {
        push('INVALID_TYPE', `${field.name}必须是文本`);
        break;
      }
      const maxLength = numberConfig(config.maxLength);
      if (maxLength !== undefined && value.length > maxLength) {
        push('MAX_LENGTH', `${field.name}最多 ${maxLength} 个字符`);
      }
      if (typeof config.pattern === 'string') {
        let pattern: RegExp | null = null;
        try {
          pattern = new RegExp(config.pattern);
        } catch {
          pattern = null;
        }
        if (pattern && !pattern.test(value)) {
          push('INVALID_FORMAT', `${field.name}格式不正确`);
        }
      }
      break;
    }
    case 'number':
    case 'money':
    case 'percent': {
      const decimal = parseDecimal(value);
      if (!decimal) {
        push('INVALID_TYPE', `${field.name}必须是数值`);
        break;
      }
      if (field.type === 'percent' && (decimal.lt(0) || decimal.gt(100))) {
        push('INVALID_VALUE', `${field.name}必须在 0 到 100 之间`);
      }
      const precision = numberConfig(config.precision);
      if (precision !== undefined && decimal.decimalPlaces() > precision) {
        push('INVALID_FORMAT', `${field.name}最多保留 ${precision} 位小数`);
      }
      const min = numberConfig(config.min);
      const max = numberConfig(config.max);
      if (min !== undefined && decimal.lt(min)) {
        push('MIN_VALUE', `${field.name}不能小于 ${min}`);
      }
      if (max !== undefined && decimal.gt(max)) {
        push('MAX_VALUE', `${field.name}不能大于 ${max}`);
      }
      break;
    }
    case 'date': {
      if (!isValidDateString(value)) {
        push('INVALID_VALUE', `${field.name}必须是 YYYY-MM-DD 格式的有效日期`);
      }
      break;
    }
    case 'datetime': {
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
        push('INVALID_VALUE', `${field.name}必须是有效的 ISO 8601 日期时间`);
      }
      break;
    }
    case 'select': {
      if (typeof value !== 'string') {
        push('INVALID_TYPE', `${field.name}必须是单选值`);
        break;
      }
      const options = optionValues(config.options);
      if (options && !options.has(value)) {
        push('INVALID_OPTION', `${field.name}不是有效选项`);
      }
      break;
    }
    case 'multi_select': {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
        push('INVALID_TYPE', `${field.name}必须是字符串数组`);
        break;
      }
      const options = optionValues(config.options);
      if (options && value.some((item) => !options.has(item as string))) {
        push('INVALID_OPTION', `${field.name}包含无效选项`);
      }
      break;
    }
    case 'boolean': {
      if (typeof value !== 'boolean') push('INVALID_TYPE', `${field.name}必须是布尔值`);
      break;
    }
    case 'user':
    case 'org':
    case 'position':
    case 'relation': {
      const multiple = config.multiple === true;
      if (multiple) {
        if (!Array.isArray(value) || value.some((item) => !isUuid(item))) {
          push('INVALID_TYPE', `${field.name}必须是 UUID 数组`);
        }
      } else if (!isUuid(value)) {
        push('INVALID_TYPE', `${field.name}必须是 UUID`);
      }
      break;
    }
    case 'image':
    case 'file': {
      if (!Array.isArray(value) || value.some((item) => !isUuid(item))) {
        push('INVALID_TYPE', `${field.name}必须是文件 ID 数组`);
        break;
      }
      const maxCount = numberConfig(config.maxCount);
      if (maxCount !== undefined && value.length > maxCount) {
        push('MAX_COUNT', `${field.name}最多 ${maxCount} 个文件`);
      }
      break;
    }
    case 'signature': {
      if (!isUuid(value)) push('INVALID_TYPE', `${field.name}必须是文件 ID`);
      break;
    }
    case 'location': {
      if (!isLocationValue(value)) {
        push('INVALID_TYPE', `${field.name}必须是包含经纬度的定位对象`);
      }
      break;
    }
    case 'lookup':
    case 'formula':
    case 'rollup':
      break;
    default:
      break;
  }

  return errors;
}

function applyEffect(
  effect: RuleEffect,
  ruleId: string,
  fields: Record<string, FormState>,
  data: FormData,
  context: FormRuntimeContext,
  warnings: FormWarning[],
): boolean {
  if (effect.type === 'set_value') {
    const field = fields[effect.field];
    if (!field) {
      warnings.push({
        code: 'RULE_TARGET_NOT_FOUND',
        ruleId,
        field: effect.field,
        message: `规则目标字段不存在：${effect.field}`,
      });
      return false;
    }
    if (field.readonly) {
      warnings.push({
        code: 'RULE_SET_COMPUTED_FIELD',
        ruleId,
        field: effect.field,
        message: `不能通过规则写入只读字段：${effect.field}`,
      });
      return false;
    }
    const value = resolveEffectValue(effect.value, data, context, warnings, effect.field);
    if (Object.is(data[effect.field], value)) return false;
    data[effect.field] = value;
    field.value = value;
    return true;
  }

  let changed = false;
  for (const code of effect.fields) {
    const field = fields[code];
    if (!field) {
      warnings.push({
        code: 'RULE_TARGET_NOT_FOUND',
        ruleId,
        field: code,
        message: `规则目标字段不存在：${code}`,
      });
      continue;
    }
    if (effect.type === 'show' && !field.visible) {
      field.visible = true;
      changed = true;
    } else if (effect.type === 'hide' && field.visible) {
      field.visible = false;
      changed = true;
    } else if (effect.type === 'require' && !field.required) {
      field.required = true;
      changed = true;
    } else if (effect.type === 'optional' && field.required) {
      field.required = false;
      changed = true;
    } else if (effect.type === 'readonly' && !field.readonly) {
      field.readonly = true;
      changed = true;
    } else if (effect.type === 'editable' && field.readonly) {
      field.readonly = false;
      changed = true;
    }
  }
  return changed;
}

function resolveEffectValue(
  value: unknown,
  data: FormData,
  context: FormRuntimeContext,
  warnings: FormWarning[],
  fieldCode: string,
): unknown {
  if (isRecord(value) && 'formula' in value) {
    try {
      return evaluateFormula(value.formula as FormulaExpression, {
        data,
        variables: context.variables,
        today: context.today,
        now: context.now,
      }).value;
    } catch (error) {
      warnings.push({
        code: 'FORMULA_FAILED',
        field: fieldCode,
        message: error instanceof Error ? error.message : '联动赋值公式求值失败',
      });
      return null;
    }
  }
  return value;
}

function computeDerivedFields(
  schema: FormSchema,
  data: FormData,
  subtables: SubtableData,
  context: FormRuntimeContext,
  warnings: FormWarning[],
): boolean {
  let changed = false;
  for (const field of schema.fields) {
    if (field.type === 'formula') {
      const expression = field.config?.expr;
      if (expression === undefined) continue;
      try {
        const result = evaluateFormula(expression as FormulaExpression, {
          data,
          subtables,
          variables: context.variables,
          today: context.today,
          now: context.now,
        });
        for (const warning of result.warnings) {
          warnings.push({
            code: 'FORMULA_FAILED',
            field: field.code,
            message: warning.message,
          });
        }
        if (!Object.is(data[field.code], result.value)) {
          data[field.code] = result.value;
          changed = true;
        }
      } catch (error) {
        warnings.push({
          code: 'FORMULA_FAILED',
          field: field.code,
          message: error instanceof Error ? error.message : '公式求值失败',
        });
      }
    }
    if (field.type === 'rollup') {
      const config = field.config ?? {};
      const subtableCode = typeof config.subtableCode === 'string' ? config.subtableCode : '';
      const fieldCode = typeof config.fieldCode === 'string' ? config.fieldCode : '';
      const agg = String(config.agg ?? '');
      if (!subtableCode || !fieldCode || !agg) continue;
      try {
        const value = computeRollup(subtables[subtableCode] ?? [], fieldCode, agg);
        if (!Object.is(data[field.code], value)) {
          data[field.code] = value;
          changed = true;
        }
      } catch (error) {
        warnings.push({
          code: 'ROLLUP_FAILED',
          field: field.code,
          message: error instanceof Error ? error.message : '子表汇总失败',
        });
      }
    }
  }
  return changed;
}

function computeRollup(
  rows: Array<Record<string, unknown>>,
  fieldCode: string,
  agg: string,
): string | number | null {
  if (agg === 'count') return rows.length;
  const values: Decimal[] = [];
  for (const row of rows) {
    const parsed = parseDecimal(row[fieldCode]);
    if (parsed) values.push(parsed);
  }
  if (values.length === 0) return agg === 'sum' ? '0' : null;
  if (agg === 'sum')
    return values.reduce((acc, value) => acc.plus(value), new Decimal(0)).toString();
  if (agg === 'avg') {
    return values
      .reduce((acc, value) => acc.plus(value), new Decimal(0))
      .div(values.length)
      .toString();
  }
  if (agg === 'min') return Decimal.min(...values).toString();
  if (agg === 'max') return Decimal.max(...values).toString();
  throw new Error(`不支持的汇总方式：${agg}`);
}

function isComputed(field: FieldDefinition): boolean {
  return COMPUTED_FIELD_TYPES.includes(field.type as ComputedFieldType);
}

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isRecord(value)) return Object.keys(value).length === 0;
  return false;
}

function numberConfig(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseDecimal(value: unknown): Decimal | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? new Decimal(value) : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    try {
      return new Decimal(value);
    } catch {
      return null;
    }
  }
  return null;
}

function optionValues(options: unknown): Set<string> | null {
  if (!Array.isArray(options)) return null;
  const values = new Set<string>();
  for (const option of options) {
    if (isRecord(option) && typeof option.value === 'string') values.add(option.value);
  }
  return values;
}

function isUuid(value: unknown): boolean {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

function isValidDateString(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function isLocationValue(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { lat, lng } = value;
  return (
    typeof lat === 'number' &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90 &&
    typeof lng === 'number' &&
    Number.isFinite(lng) &&
    lng >= -180 &&
    lng <= 180
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
