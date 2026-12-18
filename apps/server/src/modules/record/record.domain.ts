import Decimal from 'decimal.js';
import { evaluateFormula, type FormulaExpression } from '@atlas/expr';
import type {
  FieldDefinition,
  FormData,
  FormSchema,
  SerialRule,
  SubtableData,
} from '@atlas/form-core';
import { maskSensitiveValue } from '../iam/iam.data-scope';

export interface RecordRuntimeContext {
  currentUser: { id: string; name?: string };
  currentOrg?: { id: string } | null;
  today: string;
  now: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function bucketKeyFor(rule: SerialRule, now = new Date()): string {
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  switch (rule.resetPolicy) {
    case 'daily':
      return `${year}${month}${day}`;
    case 'monthly':
      return `${year}${month}`;
    case 'yearly':
      return year;
    default:
      return 'ALL';
  }
}

export function dateSegment(rule: SerialRule, now = new Date()): string {
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  switch (rule.dateFormat) {
    case 'YYYY':
      return year;
    case 'YYYYMM':
      return `${year}${month}`;
    case 'YYYYMMDD':
      return `${year}${month}${day}`;
    default:
      return '';
  }
}

export function formatSerial(rule: SerialRule, sequence: number, now = new Date()): string {
  const sequencePart = String(sequence).padStart(rule.seqDigits, '0');
  const parts = [rule.prefix, dateSegment(rule, now), sequencePart].filter((part) => part !== '');
  return parts.join(rule.separator);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(displayValue).filter(Boolean).join('、');
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.name === 'string') return record.name;
    if (typeof record.label === 'string') return record.label;
    return '';
  }
  return String(value);
}

export function renderRecordTitle(
  schema: FormSchema,
  data: FormData,
  serialNo: string | null,
  fallback: string,
  currentUser?: { id?: string; name?: string },
): string {
  const fieldMap = new Map(schema.fields.map((f) => [f.code, f]));
  const template = schema.titleTemplate?.trim();
  if (template) {
    const rendered = template
      .replace(/\{([A-Za-z][A-Za-z0-9_]{0,63})\}/g, (_match, code: string) => {
        if (code === 'serial_no') return serialNo ?? '';
        const raw = data[code];
        const field = fieldMap.get(code);
        if (field?.type === 'user' && typeof raw === 'string') {
          if (currentUser?.id && raw === currentUser.id && currentUser.name) {
            return currentUser.name;
          }
          if (UUID_RE.test(raw)) return '';
        }
        if (field?.type === 'select' && typeof raw === 'string') {
          const options =
            (field.config?.options as Array<{ value?: unknown; label?: unknown }> | undefined) ?? [];
          const hit = options.find((opt) => opt.value === raw);
          if (hit && typeof hit.label === 'string') return hit.label;
        }
        const text = displayValue(raw);
        return UUID_RE.test(text) ? '' : text;
      })
      .replace(/\s*·\s*的/g, ' · ')
      .replace(/\s*·\s*$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (rendered) return rendered.slice(0, 500);
  }
  if (serialNo) return serialNo;
  const primary = schema.primaryField ? data[schema.primaryField] : undefined;
  const primaryText = displayValue(primary).trim();
  if (primaryText) return primaryText.slice(0, 500);
  for (const field of schema.fields) {
    if (['text', 'textarea', 'select'].includes(field.type)) {
      const text = displayValue(data[field.code]).trim();
      if (text) return text.slice(0, 500);
    }
  }
  return fallback.slice(0, 500);
}

export function buildRuntimeContext(
  currentUser: { id: string; name?: string },
  currentOrgId: string | null | undefined,
  now = new Date(),
): RecordRuntimeContext {
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate(),
  ).padStart(2, '0')}`;
  return {
    currentUser,
    currentOrg: currentOrgId ? { id: currentOrgId } : null,
    today,
    now: now.toISOString(),
  };
}

export function applyFieldDefaults(
  schema: FormSchema,
  data: FormData,
  context: RecordRuntimeContext,
): FormData {
  const next: FormData = { ...data };
  for (const field of schema.fields) {
    if (next[field.code] !== undefined && next[field.code] !== null) continue;
    if (field.defaultValue !== undefined) {
      next[field.code] = field.defaultValue;
      continue;
    }
    if (field.type === 'date' && field.config?.defaultToday === true) {
      next[field.code] = context.today;
      continue;
    }
    if (field.type === 'datetime' && field.config?.defaultNow === true) {
      next[field.code] = context.now;
      continue;
    }
    if (
      (field.type === 'user' || field.type === 'org' || field.type === 'position') &&
      field.config?.defaultCurrentUser === true
    ) {
      next[field.code] = context.currentUser.id;
      continue;
    }
    if (field.type === 'org' && field.config?.defaultCurrentOrg === true && context.currentOrg) {
      next[field.code] = context.currentOrg.id;
    }
  }
  return next;
}

export function computeSubtableFormulas(
  fields: FieldDefinition[],
  rows: Array<Record<string, unknown>>,
  mainData: FormData,
  subtables: SubtableData,
): Array<Record<string, unknown>> {
  return rows.map((row) => {
    const next = { ...row };
    for (const field of fields) {
      if (field.type !== 'formula') continue;
      const expression = field.config?.expr;
      if (expression === undefined) continue;
      try {
        const result = evaluateFormula(expression as FormulaExpression, {
          data: { ...mainData, ...next },
          subtables,
        });
        next[field.code] = result.value;
      } catch {
        // 子表行公式错误不阻断整行写入；主表校验会返回可展示错误。
      }
    }
    return next;
  });
}

export function normalizeDateValue(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === 'string' && DATE_PATTERN.test(value.trim())) return value.trim();
  return null;
}

export function decimalString(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  try {
    const decimal = new Decimal(String(value).trim());
    return decimal.isFinite() ? decimal.toString() : null;
  } catch {
    return null;
  }
}

export function sanitizeImportCell(field: FieldDefinition, value: unknown): unknown {
  if (value === null || value === undefined || value === '') return undefined;
  switch (field.type) {
    case 'number':
    case 'money':
    case 'percent':
      return decimalString(value) ?? value;
    case 'boolean':
      if (typeof value === 'boolean') return value;
      if (['true', '1', '是', 'yes', 'Y', 'y'].includes(String(value).trim())) return true;
      if (['false', '0', '否', 'no', 'N', 'n'].includes(String(value).trim())) return false;
      return value;
    case 'date':
      return normalizeDateValue(value) ?? value;
    case 'datetime': {
      if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
      return typeof value === 'string' ? value.trim() : value;
    }
    case 'multi_select': {
      if (Array.isArray(value)) return value;
      return String(value)
        .split(/[,，、]/)
        .map((item) => item.trim())
        .filter(Boolean);
    }
    case 'user':
    case 'org':
    case 'position':
    case 'relation': {
      if (field.config?.multiple === true && !Array.isArray(value)) {
        return String(value)
          .split(/[,，、]/)
          .map((item) => item.trim())
          .filter(Boolean);
      }
      return typeof value === 'string' ? value.trim() : value;
    }
    default:
      return typeof value === 'string' ? value.trim() : value;
  }
}

export function filterSchemaFields(
  schema: FormSchema,
  fieldAccess: ReadonlyMap<string, string>,
  includeHidden = false,
): FieldDefinition[] {
  return schema.fields.filter((field) => {
    const status = (field as FieldDefinition & { status?: string }).status;
    if (!includeHidden && (field.hidden === true || status === 'hidden')) return false;
    return fieldAccess.get(field.code) !== 'hidden';
  });
}

export function stripUnknownFields(schema: FormSchema, data: FormData): FormData {
  const allowed = new Set(schema.fields.map((field) => field.code));
  return Object.fromEntries(Object.entries(data).filter(([key]) => allowed.has(key)));
}

export function stripDataByFieldAccess(
  data: FormData,
  fields: FieldDefinition[],
  fieldAccess: ReadonlyMap<string, string>,
): FormData {
  const visible = new Set(
    fields.filter((field) => fieldAccess.get(field.code) !== 'hidden').map((field) => field.code),
  );
  const output: FormData = {};
  for (const [key, value] of Object.entries(data)) {
    if (!visible.has(key)) continue;
    output[key] = fieldAccess.get(key) === 'masked' ? maskSensitiveValue(value) : value;
  }
  return output;
}

export function diffObjects(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const beforeDiff: Record<string, unknown> = {};
  const afterDiff: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (!Object.is(before[key], after[key])) {
      beforeDiff[key] = before[key] ?? null;
      afterDiff[key] = after[key] ?? null;
    }
  }
  return { before: beforeDiff, after: afterDiff };
}
