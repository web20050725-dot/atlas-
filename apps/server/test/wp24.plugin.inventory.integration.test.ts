import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { tenants } from '../src/common/db/schema/system';
import { users } from '../src/common/db/schema/auth';
import { objectDefs } from '../src/common/db/schema/meta';
import { invBalances, invLedger, tenantPlugins } from '../src/common/db/schema/inventory';
import { automations, domainEvents } from '../src/common/db/schema/automation';
import type { AuthContext } from '../src/modules/auth/auth.types';
import { PluginService } from '../src/modules/plugin/plugin.service';
import { AutomationService } from '../src/modules/automation/automation.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

interface InjectResponse {
  statusCode: number;
  body: string;
  headers: Record<string, unknown>;
}

describeWithDatabase('WP-24 插件框架与库存台账插件', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let pool: { end: () => Promise<void> };
  let auth: AuthContext;
  let cookie = '';
  let csrf = '';
  const warehouseId = randomUUID();
  const materialId = randomUUID();

  function data<T>(response: { body: string }): T {
    const parsed = JSON.parse(response.body) as { data?: T };
    return (parsed.data ?? parsed) as T;
  }

  function cookieHeader(response: { headers: Record<string, unknown> }): string {
    const raw = response.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
    return list.map((item) => String(item).split(';')[0]).join('; ');
  }

  function cookieValue(response: { headers: Record<string, unknown> }, name: string): string {
    const raw = response.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
    const found = list.map(String).find((item) => item.startsWith(`${name}=`));
    return found ? decodeURIComponent(found.slice(name.length + 1).split(';')[0] ?? '') : '';
  }

  async function inject(
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    options: { payload?: unknown } = {},
  ): Promise<InjectResponse> {
    return app.inject({
      method,
      url,
      headers: {
        cookie,
        ...(method === 'GET' ? {} : { 'x-csrf-token': csrf }),
      },
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    }) as unknown as InjectResponse;
  }

  async function apply(changesetId: string): Promise<void> {
    const response = await inject('POST', `/api/v1/config/changesets/${changesetId}/apply`, {
      payload: { confirmHighRisk: true },
    });
    expect(response.statusCode, response.body).toBe(200);
  }

  async function installPlugin(): Promise<string> {
    const response = await inject('POST', '/api/v1/plugins/plugin_inventory/install');
    expect(response.statusCode, response.body).toBe(201);
    const result = data<{ changesetId: string; requiresApply: boolean }>(response);
    expect(result.requiresApply).toBe(true);
    return result.changesetId;
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    const created = createDatabase(databaseUrl);
    database = created.db;
    pool = created.pool;
    await database.execute(sql`truncate table tenants cascade`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const boot = await app.inject({
      method: 'POST',
      url: '/api/v1/system/bootstrap',
      payload: {
        companyName: 'WP24 库存测试企业',
        adminUsername: 'wp24admin',
        adminName: 'WP24 管理员',
        adminPassword: 'Atlas-WP24-strong!',
      },
    });
    expect(boot.statusCode, boot.body).toBe(200);

    const tenant = (await database.select().from(tenants).limit(1))[0];
    const user = (await database.select().from(users).limit(1))[0];
    if (!tenant || !user) throw new Error('测试租户初始化失败');
    auth = {
      tenant,
      user,
      session: { id: randomUUID(), ip: '127.0.0.1' },
      via: 'web',
      currentUser: {
        id: user.id,
        username: 'wp24admin',
        name: 'WP24 管理员',
        isConfigAdmin: true,
        permissions: ['*'],
        dataScope: 'all',
        configVersion: tenant.configVersion,
        mustChangePassword: false,
      },
    } as unknown as AuthContext;

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp24admin', password: 'Atlas-WP24-strong!' },
    });
    expect(first.statusCode, first.body).toBe(200);
    const changed = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: {
        cookie: cookieHeader(first),
        'x-csrf-token': cookieValue(first, 'atlas_csrf'),
      },
      payload: { currentPassword: 'Atlas-WP24-strong!', newPassword: 'Atlas-WP24-strong2!' },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp24admin', password: 'Atlas-WP24-strong2!' },
    });
    expect(second.statusCode, second.body).toBe(200);
    cookie = cookieHeader(second);
    csrf = cookieValue(second, 'atlas_csrf');
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it('PLG-T01 未安装插件时库存接口拒绝，安装只生成待发布变更集', async () => {
    const list = await inject('GET', '/api/v1/plugins');
    expect(list.statusCode, list.body).toBe(200);
    const plugins = data<Array<{ code: string; enabled: boolean; version: string }>>(list);
    expect(plugins.find((item) => item.code === 'plugin_inventory')).toMatchObject({
      enabled: false,
      version: '1.1.0',
    });

    const early = await inject('POST', '/api/v1/plugins/plugin_inventory/inbound', {
      payload: { warehouseId, materialId, qty: '1' },
    });
    expect(early.statusCode, early.body).toBe(409);
    expect(JSON.parse(early.body).error?.code ?? JSON.parse(early.body).code).toBe(
      'INV_PLUGIN_NOT_ENABLED',
    );

    const changesetId = await installPlugin();
    expect(changesetId).toBeTruthy();
    const beforeApply = await database
      .select()
      .from(tenantPlugins)
      .where(eq(tenantPlugins.tenantId, auth.tenant.id));
    expect(beforeApply).toHaveLength(0);

    const changeset = await inject('GET', `/api/v1/config/changesets/${changesetId}`);
    expect(changeset.statusCode, changeset.body).toBe(200);
    const detail = data<{ opsJson: Array<{ op: string }> }>(changeset);
    expect(detail.opsJson.map((op) => op.op)).toEqual(
      expect.arrayContaining(['object.create', 'plugin.enable']),
    );

    await apply(changesetId);
    const objects = await database
      .select({ code: objectDefs.code, isPlugin: objectDefs.isPlugin })
      .from(objectDefs)
      .where(eq(objectDefs.tenantId, auth.tenant.id));
    expect(
      objects
        .filter((row) => row.isPlugin)
        .map((row) => row.code)
        .sort(),
    ).toEqual([
      'inv_convert',
      'inv_inbound',
      'inv_outbound',
      'inv_sku',
      'inv_stocktake',
      'inv_transfer',
      'inv_warehouse',
    ]);
    const afterApply = await database
      .select()
      .from(tenantPlugins)
      .where(eq(tenantPlugins.tenantId, auth.tenant.id));
    expect(afterApply).toHaveLength(1);
  });

  it('INV-T01 入库/出库行锁更新余额，只追加流水，负库存默认拦截', async () => {
    const inbound = await inject('POST', '/api/v1/plugins/plugin_inventory/inbound', {
      payload: { warehouseId, materialId, qty: '10.5', note: '期初入库' },
    });
    expect(inbound.statusCode, inbound.body).toBe(201);
    expect(data<{ balanceAfter: string }>(inbound).balanceAfter).toBe('10.5000');

    const outbound = await inject('POST', '/api/v1/plugins/plugin_inventory/outbound', {
      payload: { warehouseId, materialId, qty: '4' },
    });
    expect(outbound.statusCode, outbound.body).toBe(201);
    expect(data<{ balanceAfter: string }>(outbound).balanceAfter).toBe('6.5000');

    const rejected = await inject('POST', '/api/v1/plugins/plugin_inventory/outbound', {
      payload: { warehouseId, materialId, qty: '100' },
    });
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(JSON.parse(rejected.body).error?.code ?? JSON.parse(rejected.body).code).toBe(
      'INV_NEGATIVE_STOCK',
    );

    const balances = await database
      .select()
      .from(invBalances)
      .where(eq(invBalances.tenantId, auth.tenant.id));
    expect(balances).toHaveLength(1);
    expect(balances[0]?.qty).toBe('6.5000');
    const ledger = await database
      .select()
      .from(invLedger)
      .where(eq(invLedger.tenantId, auth.tenant.id));
    expect(ledger).toHaveLength(2);
    expect(ledger.map((row) => row.direction).sort()).toEqual(['in', 'out']);
  });

  it('INV-T02 插件设置走变更集，允许负库存后出库与盘点可调整', async () => {
    const patch = await inject('PATCH', '/api/v1/plugins/plugin_inventory/settings', {
      payload: { allowNegativeStock: true },
    });
    expect(patch.statusCode, patch.body).toBe(201);
    const settingsChangeset = data<{ changesetId: string }>(patch).changesetId;
    await apply(settingsChangeset);

    const outbound = await inject('POST', '/api/v1/plugins/plugin_inventory/outbound', {
      payload: { warehouseId, materialId, qty: '100' },
    });
    expect(outbound.statusCode, outbound.body).toBe(201);
    expect(data<{ balanceAfter: string }>(outbound).balanceAfter).toBe('-93.5000');

    const stocktake = await inject('POST', '/api/v1/plugins/plugin_inventory/stocktake', {
      payload: { warehouseId, materialId, countedQty: '7', note: '月盘' },
    });
    expect(stocktake.statusCode, stocktake.body).toBe(201);
    expect(data<{ balanceAfter: string; direction: string }>(stocktake)).toMatchObject({
      direction: 'adjust',
      balanceAfter: '7.0000',
    });

    const ledger = await inject(
      'GET',
      `/api/v1/plugins/plugin_inventory/ledger?warehouseId=${warehouseId}&materialId=${materialId}`,
    );
    expect(ledger.statusCode, ledger.body).toBe(200);
    expect(data<unknown[]>(ledger)).toHaveLength(4);
  });

  it('INV-T03 自动化 plugin.invoke 复用库存服务并返回动作结果', async () => {
    const plugins = app.get(PluginService);
    const result = await plugins.executeAction(auth, 'plugin_inventory', 'inventory.in', {
      warehouseId,
      materialId,
      qty: '2.5',
      sourceObjectCode: 'pw_test',
    });
    expect(result).toMatchObject({ direction: 'in', balanceAfter: '9.5000' });
  });

  it('INV-T04 自动化 plugin.invoke 经 Worker 动作分支执行库存入库', async () => {
    const [automation] = await database
      .insert(automations)
      .values({
        tenantId: auth.tenant.id,
        code: 'wp24_auto_inventory_in',
        name: 'WP24 自动入库',
        triggerType: 'record.created',
        triggerConfig: { objectCode: 'inv_inbound' },
        actionsJson: [
          {
            type: 'plugin.invoke',
            plugin: 'plugin_inventory',
            action: 'inventory.in',
            input: {
              warehouseId: '{{trigger.data.warehouseId}}',
              materialId: '{{trigger.data.materialId}}',
              qty: '{{trigger.data.qty}}',
              sourceObjectCode: 'inv_inbound',
            },
          },
        ],
        enabled: true,
      })
      .returning();
    expect(automation?.id).toBeTruthy();
    const [event] = await database
      .insert(domainEvents)
      .values({
        tenantId: auth.tenant.id,
        eventType: 'record.created',
        aggregateType: 'record',
        aggregateId: randomUUID(),
        payload: {
          objectCode: 'inv_inbound',
          recordId: randomUUID(),
          data: { warehouseId, materialId, qty: '1.5' },
        },
      })
      .returning();
    if (!event) throw new Error('领域事件创建失败');

    const result = await app.get(AutomationService).handleEvent(event);
    expect(result).toMatchObject({ matched: 1, succeeded: 1, failed: 0 });
    const balances = await database
      .select()
      .from(invBalances)
      .where(eq(invBalances.tenantId, auth.tenant.id));
    expect(balances[0]?.qty).toBe('11.0000');
  });

  it('INV-T05 停用插件归档对象并移除启用记录，历史库存保留', async () => {
    const disable = await inject('POST', '/api/v1/plugins/plugin_inventory/disable');
    expect(disable.statusCode, disable.body).toBe(201);
    const changesetId = data<{ changesetId: string }>(disable).changesetId;
    await apply(changesetId);

    const rows = await database
      .select({ code: objectDefs.code, status: objectDefs.status })
      .from(objectDefs)
      .where(eq(objectDefs.tenantId, auth.tenant.id));
    expect(
      rows.filter((row) => row.code.startsWith('inv_')).every((row) => row.status === 'archived'),
    ).toBe(true);
    expect(
      await database.select().from(tenantPlugins).where(eq(tenantPlugins.tenantId, auth.tenant.id)),
    ).toHaveLength(0);
    expect(
      await database.select().from(invBalances).where(eq(invBalances.tenantId, auth.tenant.id)),
    ).toHaveLength(1);

    const rejected = await inject('POST', '/api/v1/plugins/plugin_inventory/inbound', {
      payload: { warehouseId, materialId, qty: '1' },
    });
    expect(rejected.statusCode, rejected.body).toBe(409);
  });
});
