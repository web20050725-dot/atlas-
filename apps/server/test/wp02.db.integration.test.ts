import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, getTableColumns, getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { createDatabase, type Database } from '../src/common/db/db';
import * as schema from '../src/common/db/schema';
import {
  tryTenantAdvisoryLock,
  withTenantAdvisoryLock,
  withTenantTransaction,
} from '../src/common/db/tenant-context';
import { DomainEventBus } from '../src/common/events/domain-event-bus';
import { requireTenantId, tenantWhere } from '../src/common/db/repository';
import { domainEvents } from '../src/common/db/schema/automation';
import { records } from '../src/common/db/schema/meta';
import { tenants } from '../src/common/db/schema/system';
import { users } from '../src/common/db/schema/auth';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('WP-02 数据库迁移、租户事务与发件箱', () => {
  let database: Database;
  let tenantId: string;
  let userId: string;
  const eventBus = new DomainEventBus();

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });

    database = createDatabase(databaseUrl).db;
    await database.execute(sql`truncate table tenants cascade`);

    const [tenant] = await database
      .insert(tenants)
      .values({ name: 'WP-02 测试租户', code: `wp02-${Date.now()}` })
      .returning({ id: tenants.id });
    if (!tenant) throw new Error('租户初始化失败');
    tenantId = tenant.id;

    const [user] = await database
      .insert(users)
      .values({
        tenantId,
        username: `wp02-user-${Date.now()}`,
        name: '测试用户',
        passwordHash: 'not-a-real-hash',
      })
      .returning({ id: users.id });
    if (!user) throw new Error('用户初始化失败');
    userId = user.id;
  });

  afterAll(async () => {
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('迁移包含全部 101 张表与关键 PostgreSQL 专属索引', async () => {
    const tableResult = await database.execute<{ count: number }>(sql`
      select count(*)::int as count
      from information_schema.tables
      where table_schema = 'public'
        and table_type = 'BASE TABLE'
        and table_name <> 'atlas_schema_migrations'
    `);
    expect(tableResult.rows[0]?.count).toBe(101);

    const indexResult = await database.execute<{ indexname: string }>(sql`
      select indexname
      from pg_indexes
      where schemaname = 'public'
        and indexname in ('ix_org_units_path', 'ix_records_data_gin', 'ix_kb_chunks_tsv')
      order by indexname
    `);
    expect(indexResult.rows.map((row) => row.indexname)).toEqual([
      'ix_kb_chunks_tsv',
      'ix_org_units_path',
      'ix_records_data_gin',
    ]);

    const partialResult = await database.execute<{ indexdef: string }>(sql`
      select indexdef from pg_indexes
      where schemaname = 'public' and indexname = 'ux_users_phone_active'
    `);
    expect(partialResult.rows[0]?.indexdef).toContain('WHERE');
  });

  it('Drizzle schema 的 101 张表与迁移列集合一致', async () => {
    const tables = Object.values(schema).filter((value): value is PgTable => is(value, PgTable));
    expect(tables).toHaveLength(101);

    for (const table of tables) {
      const tableName = getTableName(table);
      const drizzleColumns = Object.values(getTableColumns(table))
        .map((column) => column.name)
        .sort();
      const result = await database.execute<{ column_name: string }>(sql`
        select column_name
        from information_schema.columns
        where table_schema = 'public' and table_name = ${tableName}
        order by column_name
      `);
      const databaseColumns = result.rows.map((row) => row.column_name);
      expect(databaseColumns, `表 ${tableName} 列不一致`).toEqual(drizzleColumns);
    }
  });

  it('append-only 脚本只授予 audit_logs / flow_logs 的 SELECT 与 INSERT', async () => {
    await database.execute(sql`
      do $$
      begin
        if not exists (select 1 from pg_roles where rolname = 'atlas_app') then
          create role atlas_app nologin;
        end if;
      end $$;
    `);
    const grantSql = readFileSync(
      join(serverRoot, 'drizzle', '0001-append-only-grants.sql'),
      'utf8',
    );
    await database.$client.query(grantSql);

    const result = await database.execute<{ table_name: string; privilege_type: string }>(sql`
      select table_name, privilege_type
      from information_schema.role_table_grants
      where grantee = 'atlas_app'
        and table_name in ('audit_logs', 'flow_logs')
      order by table_name, privilege_type
    `);
    expect(result.rows).toEqual([
      { table_name: 'audit_logs', privilege_type: 'INSERT' },
      { table_name: 'audit_logs', privilege_type: 'SELECT' },
      { table_name: 'flow_logs', privilege_type: 'INSERT' },
      { table_name: 'flow_logs', privilege_type: 'SELECT' },
    ]);
  });

  it('租户事务设置 GUC，业务写入与发件箱事件同事务提交', async () => {
    const eventId = await withTenantTransaction(
      { tenantId, userId, traceId: 'wp02-trace' },
      async (tx) => {
        const setting = await tx.execute<{ tenant_id: string; user_id: string; trace_id: string }>(
          sql`select current_setting('app.tenant_id', true) as tenant_id,
                     current_setting('app.user_id', true) as user_id,
                     current_setting('app.trace_id', true) as trace_id`,
        );
        expect(setting.rows[0]).toEqual({
          tenant_id: tenantId,
          user_id: userId,
          trace_id: 'wp02-trace',
        });

        await tx.insert(records).values({
          tenantId,
          objectCode: 'demo_order',
          title: '事务内记录',
          data: { amount: 128 },
          ownerUserId: userId,
          createdBy: userId,
          updatedBy: userId,
        });

        return eventBus.append(tx, {
          tenantId,
          eventType: 'record.created',
          aggregateType: 'record',
          aggregateId: crypto.randomUUID(),
          payload: { objectCode: 'demo_order' },
        });
      },
      database,
    );

    const rows = await database
      .select({ id: domainEvents.id, tenantId: domainEvents.tenantId })
      .from(domainEvents)
      .where(eq(domainEvents.id, eventId));
    expect(rows).toEqual([{ id: eventId, tenantId }]);
  });

  it('事务回滚时业务数据与发件箱事件一起回滚', async () => {
    await expect(
      withTenantTransaction(
        { tenantId, userId },
        async (tx) => {
          await tx.insert(records).values({
            tenantId,
            objectCode: 'demo_order',
            title: '将被回滚',
            ownerUserId: userId,
            createdBy: userId,
            updatedBy: userId,
          });
          await eventBus.append(tx, {
            tenantId,
            eventType: 'record.rollback',
            aggregateType: 'record',
            aggregateId: crypto.randomUUID(),
            payload: {},
          });
          throw new Error('forced rollback');
        },
        database,
      ),
    ).rejects.toThrow('forced rollback');

    const result = await database.execute<{ count: number }>(sql`
      select count(*)::int as count from domain_events where event_type = 'record.rollback'
    `);
    expect(result.rows[0]?.count).toBe(0);
  });

  it('基础仓储租户过滤只返回当前租户数据', async () => {
    expect(() => requireTenantId('')).toThrow('tenantId');

    const [otherTenant] = await database
      .insert(tenants)
      .values({ name: 'WP-02 其他租户', code: `wp02-other-${Date.now()}` })
      .returning({ id: tenants.id });
    const [otherUser] = await database
      .insert(users)
      .values({
        tenantId: otherTenant.id,
        username: `wp02-other-user-${Date.now()}`,
        name: '其他租户用户',
        passwordHash: 'not-a-real-hash',
      })
      .returning({ id: users.id });

    await withTenantTransaction(
      { tenantId: otherTenant.id, userId: otherUser.id },
      async (tx) => {
        await eventBus.append(tx, {
          tenantId: otherTenant.id,
          eventType: 'record.other_tenant',
          aggregateType: 'record',
          aggregateId: crypto.randomUUID(),
          payload: {},
        });
      },
      database,
    );

    const ownRows = await database
      .select({ tenantId: domainEvents.tenantId })
      .from(domainEvents)
      .where(tenantWhere(domainEvents, tenantId));
    expect(ownRows.length).toBeGreaterThan(0);
    expect(ownRows.every((row) => row.tenantId === tenantId)).toBe(true);
  });

  it('发件箱拒绝跨租户写入', async () => {
    await expect(
      withTenantTransaction(
        { tenantId, userId },
        async (tx) => {
          await eventBus.append(tx, {
            tenantId: crypto.randomUUID(),
            eventType: 'record.invalid',
            aggregateType: 'record',
            aggregateId: crypto.randomUUID(),
            payload: {},
          });
        },
        database,
      ),
    ).rejects.toThrow('tenantId');
  });

  it('租户级事务咨询锁可阻塞同租户同命名空间并发', async () => {
    let acquireResolve!: () => void;
    const acquired = new Promise<void>((resolve) => {
      acquireResolve = resolve;
    });
    let releaseResolve!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });

    const holder = withTenantTransaction(
      { tenantId, userId },
      async (tx) => {
        await withTenantAdvisoryLock(tx, tenantId, 'cfg', async () => {
          acquireResolve();
          await release;
        });
      },
      database,
    );

    await acquired;
    let locked = true;
    await withTenantTransaction(
      { tenantId, userId },
      async (tx) => {
        locked = await tryTenantAdvisoryLock(tx, tenantId, 'cfg');
      },
      database,
    );
    expect(locked).toBe(false);

    releaseResolve();
    await holder;

    let lockedAfterRelease = false;
    await withTenantTransaction(
      { tenantId, userId },
      async (tx) => {
        lockedAfterRelease = await tryTenantAdvisoryLock(tx, tenantId, 'cfg');
      },
      database,
    );
    expect(lockedAfterRelease).toBe(true);
  });
});
