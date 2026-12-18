import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * WP-37 M5→M8 旧库增量迁移验收。
 *
 * 使用 TEST_DATABASE_URL（或 WP37_UPGRADE_DATABASE_URL）同一实例临时创建独立数据库：
 *   1. 仅执行 M5 基线迁移 0000~0007，模拟 WP-27 时期的旧库；
 *   2. 写入代表性 M5 业务数据（租户、用户、记录、知识库、通知、库存余额/流水）；
 *   3. 运行真实迁移器补齐 0008~0016；
 *   4. 断言旧数据零丢失、新表/权限生效、重复执行幂等，并清理临时库。
 */

const seedUrl = process.env.WP37_UPGRADE_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const describeWithDatabase = seedUrl ? describe : describe.skip;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(serverRoot, 'drizzle');

const M5_PATTERN = /^000[0-7][-_].*\.sql$/;

const IDS = {
  tenant: '10000000-0000-4000-8000-000000000001',
  user: '10000000-0000-4000-8000-000000000002',
  record: '10000000-0000-4000-8000-000000000003',
  kbDoc: '10000000-0000-4000-8000-000000000004',
  kbChunk: '10000000-0000-4000-8000-000000000005',
  notification: '10000000-0000-4000-8000-000000000006',
  warehouse: '10000000-0000-4000-8000-000000000007',
  material: '10000000-0000-4000-8000-000000000008',
  invBalance: '10000000-0000-4000-8000-000000000009',
  invLedger: '10000000-0000-4000-8000-00000000000a',
  fileId: '10000000-0000-4000-8000-00000000000b',
};

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function migrationFiles(): string[] {
  return readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();
}

async function applyM5Baseline(connectionString: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS atlas_schema_migrations (
        name        text PRIMARY KEY,
        checksum    text NOT NULL,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )
    `);
    for (const file of migrationFiles().filter((name) => M5_PATTERN.test(name))) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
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

    await client.query(
      `INSERT INTO tenants (id, name, code, config_version) VALUES ($1, $2, $3, 3)`,
      [IDS.tenant, 'M5 旧库租户', 'm5-legacy'],
    );
    await client.query(
      `INSERT INTO users (id, tenant_id, username, name, password_hash, must_change_password)
       VALUES ($1, $2, 'legacy-admin', '旧库管理员', 'legacy-hash', false)`,
      [IDS.user, IDS.tenant],
    );
    await client.query(
      `INSERT INTO records (id, tenant_id, object_code, serial_no, title, data, status, owner_user_id, created_by, updated_by)
       VALUES ($1, $2, 'm5_legacy', 'M5-0001', 'M5 历史记录', $3::jsonb, 'approved', $4, $4, $4)`,
      [IDS.record, IDS.tenant, JSON.stringify({ snapshot: 'keep-me', amount: 42 }), IDS.user],
    );
    await client.query(
      `INSERT INTO kb_documents (id, tenant_id, title, file_id, checksum, chunk_count, parse_status, uploaded_by)
       VALUES ($1, $2, 'M5 历史知识文档', $3, 'legacy-checksum', 1, 'ready', $4)`,
      [IDS.kbDoc, IDS.tenant, IDS.fileId, IDS.user],
    );
    await client.query(
      `INSERT INTO kb_chunks (id, tenant_id, doc_id, seq, section_title, content)
       VALUES ($1, $2, $3, 1, '历史章节', 'M5 历史知识正文，升级后必须保留')`,
      [IDS.kbChunk, IDS.tenant, IDS.kbDoc],
    );
    await client.query(
      `INSERT INTO notifications (id, tenant_id, user_id, category, title, card_json)
       VALUES ($1, $2, $3, 'system', 'M5 历史通知', $4::jsonb)`,
      [IDS.notification, IDS.tenant, IDS.user, JSON.stringify({ type: 'text', text: 'keep' })],
    );
    await client.query(
      `INSERT INTO tenant_plugins (tenant_id, code, name, version) VALUES ($1, 'plugin_inventory', '库存插件', '1.0.0')`,
      [IDS.tenant],
    );
    await client.query(
      `INSERT INTO inv_balances (id, tenant_id, warehouse_id, material_id, qty)
       VALUES ($1, $2, $3, $4, 12.5)`,
      [IDS.invBalance, IDS.tenant, IDS.warehouse, IDS.material],
    );
    await client.query(
      `INSERT INTO inv_ledger (id, tenant_id, warehouse_id, material_id, direction, qty, balance_after, note)
       VALUES ($1, $2, $3, $4, 'in', 12.5, 12.5, 'M5 期初入库')`,
      [IDS.invLedger, IDS.tenant, IDS.warehouse, IDS.material],
    );
  } finally {
    await client.end();
  }
}

describeWithDatabase('WP-37 M5 旧库增量迁移与数据保全', () => {
  const dbName = `atlas_wp37_upgrade_${Date.now()}`;
  let adminUrl = '';
  let testUrl = '';
  let created = false;

  beforeAll(async () => {
    const url = seedUrl as string;
    adminUrl = withDatabase(url, 'postgres');
    testUrl = withDatabase(url, dbName);
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE "${dbName}"`);
      created = true;
    } finally {
      await admin.end();
    }
    await applyM5Baseline(testUrl);
  });

  afterAll(async () => {
    if (!created) return;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  });

  it('M5 旧库执行 0008~0016 增量迁移后旧数据零丢失、幂等且新表权限生效', async () => {
    const before = await (async () => {
      const client = new pg.Client({ connectionString: testUrl });
      await client.connect();
      try {
        const migrations = await client.query(
          'SELECT name FROM atlas_schema_migrations ORDER BY name',
        );
        expect(migrations.rows.map((row) => row.name)).toEqual(
          migrationFiles().filter((name) => M5_PATTERN.test(name)),
        );
        return migrations.rowCount;
      } finally {
        await client.end();
      }
    })();
    expect(before).toBe(8);

    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: testUrl },
      stdio: 'pipe',
    });

    const client = new pg.Client({ connectionString: testUrl });
    await client.connect();
    try {
      const migrations = await client.query(
        'SELECT name FROM atlas_schema_migrations ORDER BY name',
      );
      expect(migrations.rows.map((row) => row.name)).toEqual(migrationFiles());
      expect(migrations.rowCount).toBe(17);

      // 旧数据完整保留
      const tenant = await client.query(
        'SELECT name, code, config_version FROM tenants WHERE id = $1',
        [IDS.tenant],
      );
      expect(tenant.rows[0]).toEqual({ name: 'M5 旧库租户', code: 'm5-legacy', config_version: 3 });

      const user = await client.query('SELECT username, name FROM users WHERE id = $1', [IDS.user]);
      expect(user.rows[0]).toEqual({ username: 'legacy-admin', name: '旧库管理员' });

      const record = await client.query('SELECT title, status, data FROM records WHERE id = $1', [
        IDS.record,
      ]);
      expect(record.rows[0].title).toBe('M5 历史记录');
      expect(record.rows[0].status).toBe('approved');
      expect(record.rows[0].data).toEqual({ snapshot: 'keep-me', amount: 42 });

      const kb = await client.query(
        `SELECT d.title, c.content FROM kb_documents d JOIN kb_chunks c ON c.doc_id = d.id WHERE d.id = $1`,
        [IDS.kbDoc],
      );
      expect(kb.rows[0]).toEqual({
        title: 'M5 历史知识文档',
        content: 'M5 历史知识正文，升级后必须保留',
      });

      const notification = await client.query('SELECT title FROM notifications WHERE id = $1', [
        IDS.notification,
      ]);
      expect(notification.rows[0].title).toBe('M5 历史通知');

      const balance = await client.query(
        'SELECT qty::text AS qty FROM inv_balances WHERE id = $1',
        [IDS.invBalance],
      );
      expect(balance.rows[0].qty).toBe('12.5000');
      const ledger = await client.query(
        'SELECT note, qty::text AS qty FROM inv_ledger WHERE id = $1',
        [IDS.invLedger],
      );
      expect(ledger.rows[0]).toEqual({ note: 'M5 期初入库', qty: '12.5000' });

      // 新模块表全部就绪
      const expectedTables = [
        'mcp_api_keys',
        'mcp_servers',
        'agent_runs',
        'guest_support_configs',
        'kb_eval_cases',
        'kb_eval_runs',
        'public_forms',
        'inv_stock_limits',
        'notify_robots',
        'collab_announcements',
        'collab_reports',
        'collab_schedules',
        'collab_projects',
        'collab_doc_documents',
        'crm_lead_conversions',
        'hr_leave_ledger',
      ];
      const tables = await client.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
        [expectedTables],
      );
      expect(new Set(tables.rows.map((row) => row.table_name))).toEqual(new Set(expectedTables));

      // 新表结构与关键列（0012 为库存表补充 SKU/质量维度）
      const invColumns = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inv_stock_limits'`,
      );
      const invColumnNames = invColumns.rows.map((row) => row.column_name);
      expect(invColumnNames).toEqual(expect.arrayContaining(['min_qty', 'max_qty']));

      // 只追加账本对应用角色授权：可查可插，不可改删（存在 atlas_app 角色时断言）
      const role = await client.query(`SELECT rolname FROM pg_roles WHERE rolname = 'atlas_app'`);
      if (role.rowCount && role.rowCount > 0) {
        for (const table of ['hr_leave_ledger', 'inv_ledger']) {
          const privileges = await client.query(
            `SELECT has_table_privilege('atlas_app', $1, 'SELECT') AS can_select,
                    has_table_privilege('atlas_app', $1, 'INSERT') AS can_insert,
                    has_table_privilege('atlas_app', $1, 'UPDATE') AS can_update,
                    has_table_privilege('atlas_app', $1, 'DELETE') AS can_delete`,
            [`public.${table}`],
          );
          expect(privileges.rows[0]).toEqual({
            can_select: true,
            can_insert: true,
            can_update: false,
            can_delete: false,
          });
        }
      }
    } finally {
      await client.end();
    }

    // 重复执行迁移器应跳过全部文件，不产生副作用
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: testUrl },
      stdio: 'pipe',
    });
    const verify = new pg.Client({ connectionString: testUrl });
    await verify.connect();
    try {
      const counts = await verify.query(
        `SELECT
           (SELECT count(*)::int FROM atlas_schema_migrations) AS migrations,
           (SELECT count(*)::int FROM tenants) AS tenants,
           (SELECT count(*)::int FROM records) AS records,
           (SELECT count(*)::int FROM inv_ledger) AS ledger`,
      );
      expect(counts.rows[0]).toEqual({ migrations: 17, tenants: 1, records: 1, ledger: 1 });
    } finally {
      await verify.end();
    }
  });
});
