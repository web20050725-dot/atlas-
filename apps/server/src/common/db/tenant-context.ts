import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { db, type Database } from './db';

export interface TenantContext {
  tenantId: string;
  userId?: string;
  traceId?: string;
  /** 自动化执行深度；业务事件写入时继承，用于死循环熔断。 */
  automationDepth?: number;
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

  const parent = tenantStorage.getStore();
  const merged: TenantContext = {
    ...parent,
    ...context,
    automationDepth: context.automationDepth ?? parent?.automationDepth,
  };

  return database.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${merged.tenantId}, true)`);
    if (merged.userId) {
      await tx.execute(sql`select set_config('app.user_id', ${merged.userId}, true)`);
    }
    if (merged.traceId) {
      await tx.execute(sql`select set_config('app.trace_id', ${merged.traceId}, true)`);
    }

    return tenantStorage.run(merged, () => work(tx));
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

/** 在不开启数据库事务的情况下设置租户上下文，供 worker/自动化动作复用。 */
export function runWithTenantContext<T>(
  context: TenantContext,
  work: () => Promise<T>,
): Promise<T> {
  const parent = tenantStorage.getStore();
  return tenantStorage.run(
    {
      ...parent,
      ...context,
      automationDepth: context.automationDepth ?? parent?.automationDepth,
    },
    work,
  );
}
