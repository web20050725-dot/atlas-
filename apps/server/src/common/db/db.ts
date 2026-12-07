import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../config/env';
import * as schema from './schema';

/** 统一数据库实例；测试可传入独立连接串创建隔离实例。 */
export function createDatabase(connectionString?: string): {
  pool: Pool;
  db: NodePgDatabase<typeof schema>;
} {
  const pool = new Pool({ connectionString });
  const db = drizzle(pool, { schema });
  return { pool, db };
}

const defaultDatabase = createDatabase(env.DATABASE_URL);

export const pool = defaultDatabase.pool;
export const db = defaultDatabase.db;

export type Database = NodePgDatabase<typeof schema>;

export async function closeDatabase(): Promise<void> {
  await defaultDatabase.pool.end();
}
