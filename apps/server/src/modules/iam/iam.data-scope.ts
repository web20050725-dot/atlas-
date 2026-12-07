import { sql, type SQL } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';

export type DataScopeType = 'self' | 'dept' | 'dept_sub' | 'orgs' | 'all' | 'custom';
export type FieldAccess = 'hidden' | 'read' | 'write';

export interface RoleDataScopeConfig {
  roleId: string;
  scopeType: DataScopeType;
  orgUnitPaths: string[];
  conditionAst?: unknown;
  objectCode: string;
}

export interface DataScopeInput {
  userId: string;
  userOrgIds: string[];
  userOrgPaths: string[];
  scopes: RoleDataScopeConfig[];
}

export interface DataScopePlan {
  /** 任一角色为 all 时为 true，调用方无需再拼范围条件。 */
  unrestricted: boolean;
  /** 参数化数据范围条件；unrestricted 时返回 TRUE。 */
  condition: SQL;
  matchedScopes: Array<{ roleId: string; scopeType: DataScopeType }>;
}

const COLUMN_FIELDS = new Set([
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

function ident(value: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(value)) {
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '数据范围字段名不合法', 403);
  }
  return value;
}

function ltreeArray(paths: readonly string[]): string {
  return `{${paths.map((path) => `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;
}

function uuidArray(ids: readonly string[]): string {
  return `{${ids.map((id) => `"${id}"`).join(',')}}`;
}

function recordColumn(alias: string, field: string): string {
  ident(alias);
  if (COLUMN_FIELDS.has(field)) return `${alias}.${field}`;
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field)) {
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '数据范围字段名不合法', 403);
  }
  return `${alias}.data->>'${field}'`;
}

/**
 * custom AST 参数化编译：只允许白名单逻辑与比较运算，绝不拼接原始 SQL。
 * 兼容 `{logic, conditions}`、`{op, items}` 与单条件 `{field, op, value}`。
 */
export function compileConditionAst(ast: unknown, alias = 'r', depth = 0): SQL {
  if (depth > 12 || typeof ast !== 'object' || ast === null) {
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '数据范围条件 AST 不合法', 403);
  }
  const node = ast as Record<string, unknown>;
  const logic = typeof node.logic === 'string' ? node.logic : node.op;
  const children = node.conditions ?? node.items;
  if ((logic === 'and' || logic === 'or') && Array.isArray(children) && children.length > 0) {
    const parts = children.map((child) => compileConditionAst(child, alias, depth + 1));
    return sql`(${sql.join(parts, sql` ${sql.raw(logic.toUpperCase())} `)})`;
  }
  if (logic === 'not') {
    const child = node.condition ?? node.item;
    return sql`(NOT ${compileConditionAst(child, alias, depth + 1)})`;
  }

  const field = node.field;
  const operator = node.op ?? node.operator;
  if (typeof field !== 'string' || typeof operator !== 'string') {
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '数据范围条件缺少字段或运算符', 403);
  }
  const column = sql.raw(recordColumn(alias, field));
  const value = resolveValue(node.value, alias);
  switch (operator) {
    case 'eq':
      return sql`${column} = ${value}`;
    case 'neq':
      return sql`${column} <> ${value}`;
    case 'gt':
      return sql`${column} > ${value}`;
    case 'gte':
      return sql`${column} >= ${value}`;
    case 'lt':
      return sql`${column} < ${value}`;
    case 'lte':
      return sql`${column} <= ${value}`;
    case 'like':
      return sql`${column} like ${value}`;
    case 'in':
      if (!Array.isArray(value)) {
        throw new AppException(ERROR_CODES.IAM_FORBIDDEN, 'in 运算值必须是数组', 403);
      }
      if (value.length === 0) return sql`false`;
      return sql`${column} in (${sql.join(
        value.map((item) => sql`${item}`),
        sql`, `,
      )})`;
    default:
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '不支持的数据范围运算符', 403);
  }
}

function resolveValue(value: unknown, alias: string): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const typed = value as Record<string, unknown>;
    if (typed.kind === 'currentUser') return sql`${sql.raw(`${alias}.owner_user_id`)}`;
    if (typed.kind === 'currentOrg') return sql`${sql.raw(`${alias}.owner_org_id`)}`;
    if ('value' in typed) return typed.value;
  }
  if (value === '$currentUser') return sql`${sql.raw(`${alias}.owner_user_id`)}`;
  if (value === '$currentOrg') return sql`${sql.raw(`${alias}.owner_org_id`)}`;
  return value;
}

/** 生成某对象的数据范围 SQL；`scopes` 已由服务层按对象 + `*` 回退筛选。 */
export function buildDataScopeSql(input: DataScopeInput, alias = 'r'): DataScopePlan {
  ident(alias);
  if (input.scopes.some((scope) => scope.scopeType === 'all')) {
    return { unrestricted: true, condition: sql`true`, matchedScopes: input.scopes };
  }

  const conditions: SQL[] = [];
  for (const scope of input.scopes) {
    switch (scope.scopeType) {
      case 'self':
        conditions.push(
          sql`(${sql.raw(`${alias}.owner_user_id`)} = ${input.userId} OR ${sql.raw(
            `${alias}.created_by`,
          )} = ${input.userId})`,
        );
        break;
      case 'dept':
        if (input.userOrgIds.length > 0) {
          conditions.push(
            sql`${sql.raw(`${alias}.owner_org_id`)} = ANY(${uuidArray(input.userOrgIds)}::uuid[])`,
          );
        }
        break;
      case 'dept_sub':
        if (input.userOrgPaths.length > 0) {
          conditions.push(sql`EXISTS (
            SELECT 1 FROM org_units o
            WHERE o.id = ${sql.raw(`${alias}.owner_org_id`)}
              AND o.path <@ ANY(${ltreeArray(input.userOrgPaths)}::ltree[])
          )`);
        }
        break;
      case 'orgs':
        if (scope.orgUnitPaths.length > 0) {
          conditions.push(sql`EXISTS (
            SELECT 1 FROM org_units o
            WHERE o.id = ${sql.raw(`${alias}.owner_org_id`)}
              AND o.path <@ ANY(${ltreeArray(scope.orgUnitPaths)}::ltree[])
          )`);
        }
        break;
      case 'custom':
        conditions.push(compileConditionAst(scope.conditionAst, alias));
        break;
      default:
        break;
    }
  }

  return {
    unrestricted: false,
    condition:
      conditions.length === 0
        ? sql`(${sql.raw(`${alias}.owner_user_id`)} = ${input.userId} OR ${sql.raw(
            `${alias}.created_by`,
          )} = ${input.userId})`
        : sql`(${sql.join(conditions, sql` OR `)})`,
    matchedScopes: input.scopes,
  };
}

/** 合并字段权限：多角色取最宽松级别。 */
export function mergeFieldAccess(current: FieldAccess, next: FieldAccess): FieldAccess {
  const rank: Record<FieldAccess, number> = { hidden: 0, read: 1, write: 2 };
  return rank[next] > rank[current] ? next : current;
}

export function defaultFieldAccess(input: {
  canCreate: boolean;
  canUpdate: boolean;
  canRead: boolean;
}): FieldAccess {
  if (input.canCreate || input.canUpdate) return 'write';
  if (input.canRead) return 'read';
  return 'hidden';
}

/** 按字段权限图裁剪响应数据；hidden 字段键值彻底移除，不以占位值下发。 */
export function sanitizeRecordData(
  data: Record<string, unknown>,
  accessByField: ReadonlyMap<string, FieldAccess>,
): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    const access = accessByField.get(key) ?? 'read';
    if (access === 'hidden') continue;
    output[key] = value;
  }
  return output;
}
