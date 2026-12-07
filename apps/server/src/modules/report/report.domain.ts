import { and, sql, type SQL } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { FieldDefinition, FormSchema } from '@atlas/form-core';
import type { FieldAccess } from '../iam/iam.data-scope';
import { RECORD_COLUMN_FIELDS } from '../record/record.query';
import type {
  ReportDateRangeInput,
  ReportDimensionInput,
  ReportMetricInput,
  ReportTimeBucket,
} from './report.schemas';

const TEMPORAL_SYSTEM_FIELDS = new Set(['created_at', 'updated_at']);
const NUMERIC_TYPES = new Set(['number', 'money', 'percent', 'rollup']);

export interface ReportFieldRef {
  code: string;
  system: boolean;
  definition?: FieldDefinition;
}

export interface ReportColumn {
  key: string;
  label: string;
  kind: 'dimension' | 'metric';
  field?: string;
  type?: string;
  bucket?: ReportTimeBucket;
  aggregation?: string;
}

export function resolveReportField(
  field: string,
  schema: FormSchema,
  fieldAccess: ReadonlyMap<string, FieldAccess>,
): ReportFieldRef {
  if (RECORD_COLUMN_FIELDS.has(field)) {
    return { code: field, system: true };
  }
  const definition = schema.fields.find((item) => item.code === field);
  if (!definition) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, `未知查询字段：${field}`, 400);
  }
  const status = (definition as FieldDefinition & { status?: string }).status;
  if (definition.hidden === true || status === 'hidden' || fieldAccess.get(field) === 'hidden') {
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, `无权读取字段：${field}`, 403, { field });
  }
  return { code: field, system: false, definition };
}

export function reportFieldType(field: ReportFieldRef): string {
  if (field.system) {
    return TEMPORAL_SYSTEM_FIELDS.has(field.code) ? 'datetime' : 'text';
  }
  return field.definition?.type ?? 'text';
}

export function isTemporalField(field: ReportFieldRef): boolean {
  const type = reportFieldType(field);
  return type === 'date' || type === 'datetime';
}

function isNumericField(field: ReportFieldRef): boolean {
  const type = reportFieldType(field);
  if (NUMERIC_TYPES.has(type)) return true;
  if (type !== 'formula') return false;
  const resultType = field.definition?.config?.resultType;
  return typeof resultType === 'string' && NUMERIC_TYPES.has(resultType);
}

function jsonRaw(field: string): SQL {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field)) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, `查询字段不合法：${field}`, 400);
  }
  return sql.raw(`records.data->>'${field}'`);
}

export function valueExpression(field: ReportFieldRef): SQL {
  if (field.system) {
    return sql.raw(`records.${field.code}`);
  }
  const raw = jsonRaw(field.code);
  const type = reportFieldType(field);
  if (type === 'number' || type === 'money' || type === 'percent' || type === 'rollup') {
    return sql`(${raw})::numeric`;
  }
  if (type === 'formula') {
    const resultType = field.definition?.config?.resultType;
    if (typeof resultType === 'string' && NUMERIC_TYPES.has(resultType)) {
      return sql`(${raw})::numeric`;
    }
    if (resultType === 'date' || resultType === 'datetime') {
      return sql`(${raw})::timestamptz`;
    }
  }
  if (type === 'boolean') return sql`(${raw})::boolean`;
  if (type === 'date') return sql`(${raw})::date`;
  if (type === 'datetime') return sql`(${raw})::timestamptz`;
  return raw;
}

function numericExpression(field: ReportFieldRef): SQL {
  if (!isNumericField(field)) {
    throw new AppException(
      ERROR_CODES.VALIDATION_FAILED,
      `字段 ${field.code} 不是数值字段，不能执行数值聚合`,
      400,
    );
  }
  return valueExpression(field);
}

function bucketFormat(bucket: ReportTimeBucket): string {
  switch (bucket) {
    case 'day':
      return 'YYYY-MM-DD';
    case 'week':
      return 'IYYY-"W"IW';
    case 'month':
      return 'YYYY-MM';
    case 'quarter':
      return 'YYYY-"Q"Q';
    case 'year':
      return 'YYYY';
  }
}

export function dimensionExpression(
  field: ReportFieldRef,
  bucket: ReportTimeBucket | undefined,
  timezone: string,
): { expression: SQL; bucket?: ReportTimeBucket } {
  if (!isTemporalField(field)) {
    if (bucket) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        `非日期字段 ${field.code} 不能使用时间粒度`,
        400,
      );
    }
    return { expression: valueExpression(field) };
  }

  const effectiveBucket = bucket ?? 'day';
  const type = reportFieldType(field);
  const base = valueExpression(field);
  const local = type === 'datetime' ? sql`(${base} AT TIME ZONE ${timezone})` : base;
  return {
    expression: sql`to_char(date_trunc(${effectiveBucket}, ${local}), ${bucketFormat(effectiveBucket)})`,
    bucket: effectiveBucket,
  };
}

export function metricExpression(
  field: ReportFieldRef | undefined,
  metric: ReportMetricInput,
): SQL {
  if (metric.op === 'count') {
    return field ? sql`count(${valueExpression(field)})` : sql`count(*)`;
  }
  if (!field) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, `${metric.op} 聚合必须指定字段`, 400);
  }
  if (metric.op === 'count_distinct') {
    return sql`count(distinct ${valueExpression(field)})`;
  }
  const expression = numericExpression(field);
  switch (metric.op) {
    case 'sum':
      return sql`sum(${expression})`;
    case 'avg':
      return sql`avg(${expression})`;
    case 'min':
      return sql`min(${expression})`;
    case 'max':
      return sql`max(${expression})`;
    default:
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, `不支持的聚合方式：${metric.op}`, 400);
  }
}

export function defaultDimensionAlias(
  dimension: ReportDimensionInput,
  bucket: ReportTimeBucket | undefined,
): string {
  return bucket ? `${dimension.field}_${bucket}` : dimension.field;
}

export function defaultMetricAlias(metric: ReportMetricInput): string {
  return metric.field ? `${metric.op}_${metric.field}` : metric.op;
}

export function uniqueAlias(base: string, used: Set<string>): string {
  let alias = base;
  let index = 2;
  while (used.has(alias)) {
    alias = `${base}_${index}`;
    index += 1;
  }
  used.add(alias);
  return alias;
}

function dateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function dateRangeCondition(
  field: ReportFieldRef,
  range: ReportDateRangeInput,
  timezone: string,
): SQL | undefined {
  if (!isTemporalField(field)) {
    throw new AppException(
      ERROR_CODES.VALIDATION_FAILED,
      `dateRange.field 必须是日期或时间字段：${field.code}`,
      400,
    );
  }
  const type = reportFieldType(field);
  const expression = valueExpression(field);
  const parts: SQL[] = [];

  if (range.from) {
    if (type === 'date') {
      if (!dateOnly(range.from)) {
        throw new AppException(
          ERROR_CODES.VALIDATION_FAILED,
          `日期字段 ${field.code} 的 dateRange 边界必须为 YYYY-MM-DD`,
          400,
        );
      }
      parts.push(sql`${expression} >= (${range.from}::date)`);
    } else if (dateOnly(range.from)) {
      parts.push(sql`${expression} >= ((${range.from}::date)::timestamp AT TIME ZONE ${timezone})`);
    } else {
      parts.push(sql`${expression} >= (${range.from}::timestamptz)`);
    }
  }

  if (range.to) {
    if (type === 'date') {
      if (!dateOnly(range.to)) {
        throw new AppException(
          ERROR_CODES.VALIDATION_FAILED,
          `日期字段 ${field.code} 的 dateRange 边界必须为 YYYY-MM-DD`,
          400,
        );
      }
      parts.push(sql`${expression} <= (${range.to}::date)`);
    } else if (dateOnly(range.to)) {
      parts.push(
        sql`${expression} < (((${range.to}::date + 1)::timestamp) AT TIME ZONE ${timezone})`,
      );
    } else {
      parts.push(sql`${expression} <= (${range.to}::timestamptz)`);
    }
  }

  if (parts.length === 0) return undefined;
  return and(...parts) as SQL;
}

export function normalizeReportValue(
  value: unknown,
  field: ReportFieldRef | undefined,
  bucket: ReportTimeBucket | undefined,
): unknown {
  if (value === null || value === undefined) return null;
  if (bucket) return String(value);
  if (!field) return value;
  const type = reportFieldType(field);
  if (NUMERIC_TYPES.has(type) || (type === 'formula' && isNumericField(field))) {
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) ? number : String(value);
  }
  if (type === 'boolean') return value === true || value === 'true';
  if (value instanceof Date) return value.toISOString();
  if (type === 'datetime' && typeof value === 'string') return value;
  return value;
}
