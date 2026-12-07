#!/usr/bin/env node
/**
 * 轻量迁移器：按文件名顺序执行 drizzle/*.sql，并在同一事务内记录校验和。
 * 复杂 GIN/GiST/表达式索引与 PostgreSQL 专属语义以手写 SQL 为权威。
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;
const migrationsDir = dirname(fileURLToPath(import.meta.url));

async function main() {
  const databaseUrl =
    process.env.DATABASE_URL ?? 'postgres://atlas:atlas_dev_password@localhost:5432/atlas';
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS atlas_schema_migrations (
        name        text PRIMARY KEY,
        checksum    text NOT NULL,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )
    `);

    const files = readdirSync(migrationsDir)
      .filter((file) => file.endsWith('.sql'))
      .sort();
    if (files.length === 0) {
      console.log('[migrate] 没有待执行的 SQL 文件');
      return;
    }

    for (const file of files) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const applied = await client.query(
        'SELECT checksum FROM atlas_schema_migrations WHERE name = $1',
        [file],
      );

      if (applied.rowCount > 0) {
        if (applied.rows[0].checksum !== checksum) {
          throw new Error(
            `[migrate] ${file} 已执行但内容发生变化；禁止修改历史迁移，请新增迁移文件`,
          );
        }
        console.log(`[migrate] 跳过 ${file}（已执行）`);
        continue;
      }

      console.log(`[migrate] 执行 ${file}`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO atlas_schema_migrations (name, checksum) VALUES ($1, $2)', [
          file,
          checksum,
        ]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }

    console.log('[migrate] 完成');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
