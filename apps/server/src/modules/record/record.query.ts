import { sql, type SQL } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { FieldDefinition } from '@atlas/form-core';

const MAX_FILTER_DEPTH = 12;
export const RECORD_COLUMN_FIELDS = new Set([
  'id',
  'title',
  'serial_no',
  'status',
  'flow_status',
  'owner_user_id',
  'owner_org_id',
  'created_by',
  'updated_by',
  'created_at',
  'updated_at',
]);

export interface FilterContext {
  fields: Map<string, FieldDefinition>;
  alias?: string;
  tenantId?: string;
}

function assertAlias(alias: string): void {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) {
    throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '查询别名不合法', 400);
  }
}

function assertFieldName(field: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field)) {
    throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, `查询字段不合法：${field}`, 400);
  }
}

export function fieldExpression(
  field: string,
  fieldDef: FieldDefinition | undefined,
  alias = 'records',
  forSort = false,
): SQL {
  assertAlias(alias);
  assertFieldName(field);
  if (RECORD_COLUMN_FIELDS.has(field)) return sql.raw(`${alias}.${field}`);
  if (!fieldDef) {
    throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, `未知查询字段：${field}`, 400);
  }
  const raw = sql.raw(`${alias}.data->>'${field}'`);
  if (fieldDef.type === 'number' || fieldDef.type === 'money' || fieldDef.type === 'percent') {
    return forSort ? sql`(${raw})::numeric` : sql`(${raw})::numeric`;
  }
  if (fieldDef.type === 'boolean') {
    return sql`(${raw})::boolean`;
  }
  return raw;
}

function scalar(value: unknown, field: string): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) return value.toISOString();
  throw new AppException(
    ERROR_CODES.META_VALIDATION_FAILED,
    `筛选字段 ${field} 的值类型不合法`,
    400,
  );
}

/**
 * 将前端条件 AST 编译为参数化 SQL。
 * 字段必须来自对象 schema；运算符走白名单，任何用户输入都不会进入 SQL 片段。
 */
export function compileRecordFilter(ast: unknown, context: FilterContext, depth = 0): SQL {
  if (depth > MAX_FILTER_DEPTH || !ast || typeof ast !== 'object') {
    throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '筛选条件 AST 不合法', 400);
  }
  const node = ast as Record<string, unknown>;
  const logic = node.logic;
  const children = node.conditions ?? node.items;

  if (logic === 'and' || logic === 'or') {
    if (!Array.isArray(children) || children.length === 0) {
      throw new AppException(
        ERROR_CODES.META_VALIDATION_FAILED,
        `${logic} 条件至少需要一个子条件`,
        400,
      );
    }
    const parts = children.map((child) => compileRecordFilter(child, context, depth + 1));
    return sql`(${sql.join(parts, sql` ${sql.raw(logic.toUpperCase())} `)})`;
  }
  if (logic === 'not') {
    const child = node.condition ?? node.item;
    return sql`(NOT ${compileRecordFilter(child, context, depth + 1)})`;
  }

  const field = node.field;
  const op = node.op;
  if (typeof field !== 'string' || typeof op !== 'string') {
    throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '筛选条件缺少字段或运算符', 400);
  }
  assertFieldName(field);
  if (!RECORD_COLUMN_FIELDS.has(field) && !context.fields.has(field)) {
    throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, `未知查询字段：${field}`, 400);
  }
  const column = fieldExpression(field, context.fields.get(field), context.alias);
  const rawColumn = RECORD_COLUMN_FIELDS.has(field)
    ? column
    : sql.raw(`${context.alias ?? 'records'}.data->>'${field}'`);

  switch (op) {
    case 'eq':
      return sql`${column} = ${scalar(node.value, field)}`;
    case 'neq':
      return sql`${column} <> ${scalar(node.value, field)}`;
    case 'gt':
      return sql`${column} > ${scalar(node.value, field)}`;
    case 'gte':
      return sql`${column} >= ${scalar(node.value, field)}`;
    case 'lt':
      return sql`${column} < ${scalar(node.value, field)}`;
    case 'lte':
      return sql`${column} <= ${scalar(node.value, field)}`;
    case 'contains': {
      const value = scalar(node.value, field);
      return sql`${rawColumn} ILIKE ${`%${String(value ?? '')}%`}`;
    }
    case 'starts_with': {
      const value = scalar(node.value, field);
      return sql`${rawColumn} ILIKE ${`${String(value ?? '')}%`}`;
    }
    case 'is_empty':
      return sql`(${rawColumn} IS NULL OR ${rawColumn} = '')`;
    case 'is_not_empty':
      return sql`(${rawColumn} IS NOT NULL AND ${rawColumn} <> '')`;
    case 'in': {
      if (!Array.isArray(node.value)) {
        throw new AppException(
          ERROR_CODES.META_VALIDATION_FAILED,
          `in 运算值必须是数组：${field}`,
          400,
        );
      }
      if (node.value.length === 0) return sql`false`;
      return sql`${column} IN (${sql.join(
        node.value.map((value) => sql`${scalar(value, field)}`),
        sql`, `,
      )})`;
    }
    case 'not_in': {
      if (!Array.isArray(node.value)) {
        throw new AppException(
          ERROR_CODES.META_VALIDATION_FAILED,
          `not_in 运算值必须是数组：${field}`,
          400,
        );
      }
      if (node.value.length === 0) return sql`true`;
      return sql`${column} NOT IN (${sql.join(
        node.value.map((value) => sql`${scalar(value, field)}`),
        sql`, `,
      )})`;
    }
    case 'between': {
      if (!Array.isArray(node.value) || node.value.length !== 2) {
        throw new AppException(
          ERROR_CODES.META_VALIDATION_FAILED,
          `between 运算需要两个边界值：${field}`,
          400,
        );
      }
      return sql`${column} BETWEEN ${scalar(node.value[0], field)} AND ${scalar(node.value[1], field)}`;
    }
    case 'in_org_subtree': {
      const orgId = scalar(node.value, field);
      if (typeof orgId !== 'string' || !orgId) {
        throw new AppException(
          ERROR_CODES.META_VALIDATION_FAILED,
          'in_org_subtree 需要组织 UUID',
          400,
        );
      }
      return sql`EXISTS (
        SELECT 1 FROM org_units o
        WHERE o.id = (${column})::uuid
          AND o.tenant_id = ${context.tenantId ?? ''}
          AND o.path <@ (SELECT path FROM org_units WHERE id = ${orgId} AND tenant_id = ${context.tenantId ?? ''})
      )`;
    }
    default:
      throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, `不支持的筛选运算符：${op}`, 400);
  }
}

export function compileRecordSort(
  sorts: Array<{ field: string; direction: 'asc' | 'desc' }>,
  context: FilterContext,
): SQL[] {
  return sorts.map((sort) => {
    assertFieldName(sort.field);
    if (!RECORD_COLUMN_FIELDS.has(sort.field) && !context.fields.has(sort.field)) {
      throw new AppException(
        ERROR_CODES.META_VALIDATION_FAILED,
        `未知排序字段：${sort.field}`,
        400,
      );
    }
    const expression = fieldExpression(
      sort.field,
      context.fields.get(sort.field),
      context.alias,
      true,
    );
    return sql`${expression} ${sql.raw(sort.direction.toUpperCase())} NULLS LAST`;
  });
}
