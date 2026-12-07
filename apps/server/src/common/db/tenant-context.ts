import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { db, type Database } from './db';

export interface TenantContext {
  tenantId: string;
  userId?: string;
  traceId?: string;
}

export type TenantTx = Parameters<Parameters<Database['transaction']>[0]>[0];

const tenantStorage = new AsyncLocalStorage<TenantContext>();

export function getTenantContext(): TenantContext {
  const context = tenantStorage.getStore();
  if (!context) {
    throw new AppException(ERROR_CODES.INTERNAL_ERROR, '缺少租户上下文，禁止执行数据访问', 500);
  }
  return context;
}

export function getOptionalTenantContext(): TenantContext | undefined {
  return tenantStorage.getStore();
}

/**
 * 租户事务：在同一连接内设置 app.tenant_id / app.user_id，
 * 后续可无侵入叠加 PostgreSQL RLS；所有仓储仍必须显式带 tenant_id。
 */
export async function withTenantTransaction<T>(
  context: TenantContext,
  work: (tx: TenantTx) => Promise<T>,
  database: Database = db,
): Promise<T> {
  if (!context.tenantId) {
    throw new AppException(ERROR_CODES.INTERNAL_ERROR, 'tenantId 不能为空', 500);
  }

  return database.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${context.tenantId}, true)`);
    if (context.userId) {
      await tx.execute(sql`select set_config('app.user_id', ${context.userId}, true)`);
    }
    if (context.traceId) {
      await tx.execute(sql`select set_config('app.trace_id', ${context.traceId}, true)`);
    }

    return tenantStorage.run(context, () => work(tx));
  });
}

/** 事务级咨询锁；离开事务自动释放。 */
export async function withTenantAdvisoryLock<T>(
  tx: TenantTx,
  tenantId: string,
  namespace: string,
  work: () => Promise<T>,
): Promise<T> {
  const key = `${namespace}:${tenantId}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
  return work();
}

/** 非阻塞版本；返回 false 表示当前已有同租户同命名空间事务持锁。 */
export async function tryTenantAdvisoryLock(
  tx: TenantTx,
  tenantId: string,
  namespace: string,
): Promise<boolean> {
  const key = `${namespace}:${tenantId}`;
  const result = await tx.execute<{ locked: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtext(${key})) as locked`,
  );
  return result.rows[0]?.locked === true;
}
