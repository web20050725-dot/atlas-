import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../config/env';

/**
 * 数据库连接池。
 * 连接延迟到首次查询时建立，WP-02 的全量表迁移完成后由仓储层统一使用。
 */
export const pool = new Pool({
  connectionString: env.DATABASE_URL,
});

export const db = drizzle(pool);

export async function closeDatabase(): Promise<void> {
  await pool.end();
}
