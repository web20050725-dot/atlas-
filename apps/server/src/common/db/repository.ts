import { and, eq, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { AppException, ERROR_CODES } from '@atlas/shared-types';

/** 所有业务表都必须带 tenant_id；此类型约束仓储层显式接收租户。 */
export type TenantScopedTable = PgTable & { tenantId: PgColumn };

export function requireTenantId(tenantId: string | undefined | null): string {
  if (!tenantId) {
    throw new AppException(ERROR_CODES.INTERNAL_ERROR, '仓储查询必须显式传入 tenantId', 500);
  }
  return tenantId;
}

/**
 * 构造强制带 tenant_id 的 WHERE 条件。
 * 仓储层禁止拼接裸查询；即使后续启用 RLS，也必须保留应用层租户过滤。
 */
export function tenantWhere(
  table: TenantScopedTable,
  tenantId: string,
  ...conditions: Array<SQL | undefined>
): SQL {
  const predicates = [eq(table.tenantId, requireTenantId(tenantId)), ...conditions].filter(
    (condition): condition is SQL => condition !== undefined,
  );
  return and(...predicates) as SQL;
}

/** 基础租户仓储：子类只需声明表并复用 scope()。 */
export abstract class BaseTenantRepository<TTable extends TenantScopedTable> {
  protected constructor(protected readonly table: TTable) {}

  protected scope(tenantId: string, ...conditions: Array<SQL | undefined>): SQL {
    return tenantWhere(this.table, tenantId, ...conditions);
  }
}
