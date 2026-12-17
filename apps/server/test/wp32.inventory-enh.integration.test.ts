import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { users } from '../src/common/db/schema/auth';
import { roles, roleAssignments } from '../src/common/db/schema/iam';
import { objectDefs } from '../src/common/db/schema/meta';
import {
  invBalances,
  invLedger,
  invStockLimits,
  tenantPlugins,
} from '../src/common/db/schema/inventory';
import { automations, domainEvents, notifications } from '../src/common/db/schema/automation';
import { AutomationService } from '../src/modules/automation/automation.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const PASSWORD = 'Atlas-WP32-strong!';

interface InjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json: <T = unknown>() => T;
}

function setCookies(response: InjectResponse): string[] {
  const raw = response.headers['set-cookie'];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function cookieHeader(response: InjectResponse): string {
  return setCookies(response)
    .map((cookie) => cookie.split(';')[0])
    .filter(Boolean)
    .join('; ');
}

function cookieValue(response: InjectResponse, name: string): string | undefined {
  const cookie = setCookies(response).find((item) => item.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1).split(';')[0] ?? '') : undefined;
}

describeWithDatabase('WP-32 库存插件进阶：调拨/形态转换/安全库存预警/SKU 与幂等联动', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let pool: { end: () => Promise<void> };
  let cookie = '';
  let csrf = '';
  let tenantId = '';
  let adminId = '';
  const rawWarehouseId = randomUUID();
  const lineWarehouseId = randomUUID();
  const finishedWarehouseId = randomUUID();
  const materialId = randomUUID();
  const materialId2 = randomUUID();

  async function inject(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ): Promise<InjectResponse> {
    return (await app.inject({
      method,
      url,
      headers: {
        cookie,
        ...(method === 'GET' ? {} : { 'x-csrf-token': csrf }),
      },
      ...(payload === undefined ? {} : { payload: payload as object }),
    })) as unknown as InjectResponse;
  }

  function data<T>(response: InjectResponse): T {
    return response.json<{ data: T }>().data;
  }

  async function apply(changesetId: string): Promise<void> {
    const response = await inject('POST', `/api/v1/config/changesets/${changesetId}/apply`, {
      confirmHighRisk: true,
    });
    expect(response.statusCode, response.body).toBe(200);
  }

  async function createRecord(objectCode: string, recordData: Record<string, unknown>) {
    const response = await inject('POST', `/api/v1/records/${objectCode}`, { data: recordData });
    expect(response.statusCode, response.body).toBe(201);
    return data<{ id: string; data: Record<string, unknown> }>(response);
  }

  async function ledgerFor(material: string) {
    const response = await inject(
      'GET',
      `/api/v1/plugins/plugin_inventory/ledger?materialId=${material}&limit=100`,
    );
    expect(response.statusCode, response.body).toBe(200);
    return data<Array<Record<string, unknown>>>(response);
  }

  async function balancesFor(material: string) {
    const response = await inject(
      'GET',
      `/api/v1/plugins/plugin_inventory/balances?materialId=${material}&limit=100`,
    );
    expect(response.statusCode, response.body).toBe(200);
    return data<Array<Record<string, unknown>>>(response);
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
        companyName: 'WP32 库存进阶测试企业',
        adminUsername: 'wp32admin',
        adminName: 'WP32 管理员',
        adminPassword: PASSWORD,
      },
    });
    expect(boot.statusCode, boot.body).toBe(200);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp32admin', password: PASSWORD },
    });
    expect(login.statusCode, login.body).toBe(200);
    cookie = cookieHeader(login as unknown as InjectResponse);
    csrf = cookieValue(login as unknown as InjectResponse, 'atlas_csrf') ?? '';
    const userRows = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'wp32admin'))
      .limit(1);
    adminId = userRows[0]?.id ?? '';
    tenantId = userRows[0]?.tenantId ?? '';
    expect(adminId).toBeTruthy();
    expect(tenantId).toBeTruthy();

    const install = await inject('POST', '/api/v1/plugins/plugin_inventory/install');
    expect(install.statusCode, install.body).toBe(201);
    await apply(data<{ changesetId: string }>(install).changesetId);

    const roleRows = await database
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.code, 'warehouse_keeper')))
      .limit(1);
    const keeperRoleId = roleRows[0]?.id;
    expect(keeperRoleId).toBeTruthy();
    await database.insert(roleAssignments).values({
      tenantId,
      roleId: keeperRoleId!,
      subjectType: 'user',
      subjectId: adminId,
    });

    await createRecord('inv_warehouse', { title: '原料仓', warehouse_code: 'WH-RAW' });
    await createRecord('inv_warehouse', { title: '车间线边仓', warehouse_code: 'WH-LINE' });
    await createRecord('inv_warehouse', { title: '成品仓', warehouse_code: 'WH-FG' });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  it('INV-ENH-T01 调拨与形态转换：双仓行锁、成对流水、总账守恒并防负库存', async () => {
    const pluginRows = await database
      .select({ code: objectDefs.code })
      .from(objectDefs)
      .where(eq(objectDefs.tenantId, tenantId));
    const pluginCodes = pluginRows.map((row) => row.code);
    expect(pluginCodes).toEqual(
      expect.arrayContaining([
        'inv_sku',
        'inv_transfer',
        'inv_convert',
        'inv_warehouse',
        'inv_inbound',
        'inv_outbound',
        'inv_stocktake',
      ]),
    );
    const enabled = await database
      .select({ version: tenantPlugins.version })
      .from(tenantPlugins)
      .where(eq(tenantPlugins.tenantId, tenantId))
      .limit(1);
    expect(enabled[0]?.version).toBe('1.1.0');

    const inbound = await inject('POST', '/api/v1/plugins/plugin_inventory/inbound', {
      warehouseId: rawWarehouseId,
      materialId,
      qty: '100',
      note: '期初入库',
    });
    expect(inbound.statusCode, inbound.body).toBe(201);
    expect(data<{ balanceAfter: string }>(inbound).balanceAfter).toBe('100.0000');

    const transfer = await inject('POST', '/api/v1/plugins/plugin_inventory/transfer', {
      fromWarehouseId: rawWarehouseId,
      toWarehouseId: lineWarehouseId,
      materialId,
      qty: '20',
      note: '原料调拨线边仓',
    });
    expect(transfer.statusCode, transfer.body).toBe(201);
    expect(data<{ direction: string; fromBalanceAfter: string; toBalanceAfter: string }>(transfer)).toMatchObject({
      direction: 'transfer',
      fromBalanceAfter: '80.0000',
      toBalanceAfter: '20.0000',
    });

    const convert = await inject('POST', '/api/v1/plugins/plugin_inventory/convert', {
      warehouseId: lineWarehouseId,
      materialId,
      fromQuality: 'good',
      toQuality: 'defect',
      qty: '5',
      note: '损坏转不良品',
    });
    expect(convert.statusCode, convert.body).toBe(201);
    expect(data<{ direction: string; fromBalanceAfter: string; toBalanceAfter: string }>(convert)).toMatchObject({
      direction: 'convert',
      fromBalanceAfter: '15.0000',
      toBalanceAfter: '5.0000',
    });

    const balances = await balancesFor(materialId);
    expect(balances).toHaveLength(3);
    const balanceMap = new Map(
      balances.map((row) => [`${row.warehouseId}:${row.quality}`, row.qty]),
    );
    expect(balanceMap.get(`${rawWarehouseId}:good`)).toBe('80.0000');
    expect(balanceMap.get(`${lineWarehouseId}:good`)).toBe('15.0000');
    expect(balanceMap.get(`${lineWarehouseId}:defect`)).toBe('5.0000');
    const total = balances.reduce((sum, row) => sum + Number(row.qty), 0);
    expect(total).toBe(100);

    const ledger = await ledgerFor(materialId);
    expect(ledger).toHaveLength(5);
    const byDirection = new Map(ledger.map((row) => [row.direction, row]));
    expect(byDirection.get('transfer_out')).toMatchObject({
      warehouseId: rawWarehouseId,
      qty: '-20.0000',
      balanceAfter: '80.0000',
    });
    expect(byDirection.get('transfer_in')).toMatchObject({
      warehouseId: lineWarehouseId,
      qty: '20.0000',
      balanceAfter: '20.0000',
    });
    expect(byDirection.get('convert_out')).toMatchObject({
      warehouseId: lineWarehouseId,
      quality: 'good',
      qty: '-5.0000',
      balanceAfter: '15.0000',
    });
    expect(byDirection.get('convert_in')).toMatchObject({
      warehouseId: lineWarehouseId,
      quality: 'defect',
      qty: '5.0000',
      balanceAfter: '5.0000',
    });
    const ledgerSignedSum = ledger.reduce((sum, row) => sum + Number(row.qty), 0);
    expect(ledgerSignedSum).toBe(100);

    const overTransfer = await inject('POST', '/api/v1/plugins/plugin_inventory/transfer', {
      fromWarehouseId: lineWarehouseId,
      toWarehouseId: rawWarehouseId,
      materialId,
      qty: '16',
    });
    expect(overTransfer.statusCode, overTransfer.body).toBe(409);
    expect(JSON.stringify(overTransfer.json())).toContain('INV_NEGATIVE_STOCK');

    const overConvert = await inject('POST', '/api/v1/plugins/plugin_inventory/convert', {
      warehouseId: lineWarehouseId,
      materialId,
      fromQuality: 'good',
      toQuality: 'defect',
      qty: '20',
    });
    expect(overConvert.statusCode, overConvert.body).toBe(409);
    expect(JSON.stringify(overConvert.json())).toContain('INV_NEGATIVE_STOCK');

    const overDefect = await inject('POST', '/api/v1/plugins/plugin_inventory/outbound', {
      warehouseId: lineWarehouseId,
      materialId,
      quality: 'defect',
      qty: '10',
    });
    expect(overDefect.statusCode, overDefect.body).toBe(409);
    const ledgerAfterRejected = await ledgerFor(materialId);
    expect(ledgerAfterRejected).toHaveLength(5);
    const balancesAfterRejected = await balancesFor(materialId);
    expect(
      balancesAfterRejected.reduce((sum, row) => sum + Number(row.qty), 0),
    ).toBe(100);
  });

  it('INV-ENH-T02 安全库存下限/上限预警：通知仓管员、同阈值周期去重与恢复后可再次触发', async () => {
    const limitResponse = await inject('PUT', '/api/v1/plugins/plugin_inventory/stock-limits', {
      warehouseId: rawWarehouseId,
      materialId,
      quality: 'good',
      minQty: '50',
      maxQty: '100',
    });
    expect(limitResponse.statusCode, limitResponse.body).toBe(200);
    const limit = data<{ id: string; minQty: string; maxQty: string }>(limitResponse);
    expect(limit.minQty).toBe('50.0000');
    expect(limit.maxQty).toBe('100.0000');

    const lowEvents = async () =>
      (
        await database
          .select()
          .from(domainEvents)
          .where(
            and(
              eq(domainEvents.tenantId, tenantId),
              eq(domainEvents.eventType, 'inventory.stock_low'),
            ),
          )
      ).filter((row) => row.payload.limitId === limit.id);
    const highEvents = async () =>
      (
        await database
          .select()
          .from(domainEvents)
          .where(
            and(
              eq(domainEvents.tenantId, tenantId),
              eq(domainEvents.eventType, 'inventory.stock_high'),
            ),
          )
      ).filter((row) => row.payload.limitId === limit.id);
    const notificationsForAdmin = async () =>
      database
        .select()
        .from(notifications)
        .where(and(eq(notifications.tenantId, tenantId), eq(notifications.userId, adminId)));

    const outbound1 = await inject('POST', '/api/v1/plugins/plugin_inventory/outbound', {
      warehouseId: rawWarehouseId,
      materialId,
      quality: 'good',
      qty: '40',
    });
    expect(outbound1.statusCode, outbound1.body).toBe(201);
    expect(data<{ balanceAfter: string }>(outbound1).balanceAfter).toBe('40.0000');
    expect(await lowEvents()).toHaveLength(1);
    expect((await lowEvents())[0]?.payload).toMatchObject({
      limitId: limit.id,
      alertType: 'low',
      currentQty: '40.0000',
      minQty: '50.0000',
    });
    const notificationsAfterLow = await notificationsForAdmin();
    expect(notificationsAfterLow).toHaveLength(1);
    expect(notificationsAfterLow[0]?.title).toContain('低库存预警');
    expect(JSON.stringify(notificationsAfterLow[0]?.cardJson)).toContain('40.0000');
    const limitRowLow = await database
      .select()
      .from(invStockLimits)
      .where(eq(invStockLimits.id, limit.id))
      .limit(1);
    expect(limitRowLow[0]?.lastAlertType).toBe('low');

    const outbound2 = await inject('POST', '/api/v1/plugins/plugin_inventory/outbound', {
      warehouseId: rawWarehouseId,
      materialId,
      quality: 'good',
      qty: '5',
    });
    expect(outbound2.statusCode, outbound2.body).toBe(201);
    expect(await lowEvents()).toHaveLength(1);
    expect(await notificationsForAdmin()).toHaveLength(1);

    const recover = await inject('POST', '/api/v1/plugins/plugin_inventory/inbound', {
      warehouseId: rawWarehouseId,
      materialId,
      quality: 'good',
      qty: '30',
    });
    expect(recover.statusCode, recover.body).toBe(201);
    const limitRowNormal = await database
      .select()
      .from(invStockLimits)
      .where(eq(invStockLimits.id, limit.id))
      .limit(1);
    expect(limitRowNormal[0]?.lastAlertType).toBeNull();

    const highLimit = await inject('PUT', '/api/v1/plugins/plugin_inventory/stock-limits', {
      warehouseId: rawWarehouseId,
      materialId,
      quality: 'good',
      minQty: '50',
      maxQty: '60',
    });
    expect(highLimit.statusCode, highLimit.body).toBe(200);
    expect(await highEvents()).toHaveLength(1);
    expect((await highEvents())[0]?.payload).toMatchObject({
      alertType: 'high',
      currentQty: '65.0000',
      maxQty: '60.0000',
    });
    expect(await notificationsForAdmin()).toHaveLength(2);
    const alerts = await inject('GET', '/api/v1/plugins/plugin_inventory/stock-alerts');
    expect(alerts.statusCode, alerts.body).toBe(200);
    expect(data<Array<{ alertType: string; notified: boolean; currentQty: string }>>(alerts)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ alertType: 'high', notified: true, currentQty: '65.0000' }),
      ]),
    );

    const normalOut = await inject('POST', '/api/v1/plugins/plugin_inventory/outbound', {
      warehouseId: rawWarehouseId,
      materialId,
      quality: 'good',
      qty: '10',
    });
    expect(normalOut.statusCode, normalOut.body).toBe(201);
    const alertsAfterNormal = await inject('GET', '/api/v1/plugins/plugin_inventory/stock-alerts');
    expect(data<unknown[]>(alertsAfterNormal)).toHaveLength(0);

    const lowAgain = await inject('POST', '/api/v1/plugins/plugin_inventory/outbound', {
      warehouseId: rawWarehouseId,
      materialId,
      quality: 'good',
      qty: '20',
    });
    expect(lowAgain.statusCode, lowAgain.body).toBe(201);
    expect(await lowEvents()).toHaveLength(2);
    expect(await notificationsForAdmin()).toHaveLength(3);
    const limitsList = await inject('GET', '/api/v1/plugins/plugin_inventory/stock-limits');
    expect(limitsList.statusCode, limitsList.body).toBe(200);
    expect(
      data<Array<{ id: string; currentQty: string; status: string }>>(limitsList).find(
        (row) => row.id === limit.id,
      ),
    ).toMatchObject({ currentQty: '35.0000', status: 'low' });
  });

  it('INV-ENH-T03 SKU 档案与采购/生产审批 plugin.invoke：SKU 精确更新、流水记录与重复投递幂等', async () => {
    const skuA = await createRecord('inv_sku', {
      title: '红色 M 规格',
      sku_code: 'SKU-WP32-A',
      material_id: materialId2,
      spec: 'M / 红色',
      status: 'active',
    });
    const skuB = await createRecord('inv_sku', {
      title: '蓝色 L 规格',
      sku_code: 'SKU-WP32-B',
      material_id: materialId2,
      spec: 'L / 蓝色',
      status: 'active',
    });
    expect(skuA.data.sku_code).toBe('SKU-WP32-A');
    expect(skuA.data.material_id).toBe(materialId2);

    const [purchaseAutomation] = await database
      .insert(automations)
      .values({
        tenantId,
        code: 'wp32_purchase_flow_in',
        name: '采购审批通过自动入库',
        triggerType: 'flow.approved',
        triggerConfig: { flowCode: 'office_purchase_order_flow' },
        actionsJson: [
          {
            type: 'plugin.invoke',
            plugin: 'plugin_inventory',
            action: 'inventory.in',
            input: {
              warehouseId: finishedWarehouseId,
              materialId: materialId2,
              skuId: skuA.id,
              qty: '{{trigger.data.qty}}',
              sourceObjectCode: 'office_purchase_order',
              sourceRecordId: '{{trigger.recordId}}',
              note: '采购审批自动入库',
            },
          },
        ],
        enabled: true,
      })
      .returning();
    expect(purchaseAutomation?.id).toBeTruthy();
    const [productionAutomation] = await database
      .insert(automations)
      .values({
        tenantId,
        code: 'wp32_production_flow_out',
        name: '生产审批通过自动领料出库',
        triggerType: 'flow.approved',
        triggerConfig: { flowCode: 'mfg_report_flow' },
        actionsJson: [
          {
            type: 'plugin.invoke',
            plugin: 'plugin_inventory',
            action: 'inventory.out',
            input: {
              warehouseId: finishedWarehouseId,
              materialId: materialId2,
              skuId: '{{trigger.data.sku_id}}',
              qty: '{{trigger.data.qty}}',
              sourceObjectCode: 'mfg_production_report',
              sourceRecordId: '{{trigger.recordId}}',
            },
          },
        ],
        enabled: true,
      })
      .returning();
    expect(productionAutomation?.id).toBeTruthy();

    const automationService = app.get(AutomationService);
    const insertFlowEvent = async (flowCode: string, recordId: string, objectCode: string, data: Record<string, unknown>) => {
      const [event] = await database
        .insert(domainEvents)
        .values({
          tenantId,
          eventType: 'flow.approved',
          aggregateType: 'flow_instance',
          aggregateId: randomUUID(),
          payload: { flowCode, recordId, objectCode, data },
        })
        .returning();
      if (!event) throw new Error('flow.approved 事件写入失败');
      return event;
    };

    const purchaseRecordId = randomUUID();
    const purchaseEvent = await insertFlowEvent(
      'office_purchase_order_flow',
      purchaseRecordId,
      'office_purchase_order',
      { qty: '10', sku_id: skuA.id },
    );
    const firstOutcome = await automationService.handleEvent(purchaseEvent);
    expect(firstOutcome).toMatchObject({ matched: 1, succeeded: 1, failed: 0 });
    let balances = await balancesFor(materialId2);
    expect(balances).toHaveLength(1);
    expect(balances[0]).toMatchObject({
      warehouseId: finishedWarehouseId,
      skuId: skuA.id,
      quality: 'good',
      qty: '10.0000',
    });
    let ledger = await ledgerFor(materialId2);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      direction: 'in',
      skuId: skuA.id,
      quality: 'good',
      qty: '10.0000',
      balanceAfter: '10.0000',
      sourceObjectCode: 'office_purchase_order',
      sourceRecordId: purchaseRecordId,
    });

    const duplicatePurchaseEvent = await insertFlowEvent(
      'office_purchase_order_flow',
      purchaseRecordId,
      'office_purchase_order',
      { qty: '10', sku_id: skuA.id },
    );
    const duplicateOutcome = await automationService.handleEvent(duplicatePurchaseEvent);
    expect(duplicateOutcome).toMatchObject({ matched: 1, succeeded: 1, failed: 0 });
    balances = await balancesFor(materialId2);
    expect(balances[0]?.qty).toBe('10.0000');
    ledger = await ledgerFor(materialId2);
    expect(ledger).toHaveLength(1);

    const productionRecordId = randomUUID();
    const productionEvent = await insertFlowEvent(
      'mfg_report_flow',
      productionRecordId,
      'mfg_production_report',
      { qty: '3', sku_id: skuA.id },
    );
    const productionOutcome = await automationService.handleEvent(productionEvent);
    expect(productionOutcome).toMatchObject({ matched: 1, succeeded: 1, failed: 0 });
    balances = await balancesFor(materialId2);
    expect(balances[0]?.qty).toBe('7.0000');
    ledger = await ledgerFor(materialId2);
    expect(ledger).toHaveLength(2);
    const outRow = ledger.find((row) => row.direction === 'out');
    expect(outRow).toMatchObject({
      skuId: skuA.id,
      qty: '-3.0000',
      balanceAfter: '7.0000',
      sourceObjectCode: 'mfg_production_report',
      sourceRecordId: productionRecordId,
    });

    const duplicateProductionEvent = await insertFlowEvent(
      'mfg_report_flow',
      productionRecordId,
      'mfg_production_report',
      { qty: '3', sku_id: skuA.id },
    );
    const duplicateProductionOutcome = await automationService.handleEvent(duplicateProductionEvent);
    expect(duplicateProductionOutcome).toMatchObject({ matched: 1, succeeded: 1, failed: 0 });
    balances = await balancesFor(materialId2);
    expect(balances[0]?.qty).toBe('7.0000');
    ledger = await ledgerFor(materialId2);
    expect(ledger).toHaveLength(2);

    const skuBRecordId = randomUUID();
    // 为 SKU B 配置独立采购自动化，验证按 SKU 维度隔离余额与流水。
    const [skuBAutomation] = await database
      .insert(automations)
      .values({
        tenantId,
        code: 'wp32_purchase_flow_in_sku_b',
        name: '采购审批 SKU B 自动入库',
        triggerType: 'flow.approved',
        triggerConfig: { flowCode: 'office_purchase_order_flow_sku_b' },
        actionsJson: [
          {
            type: 'plugin.invoke',
            plugin: 'plugin_inventory',
            action: 'inventory.in',
            input: {
              warehouseId: finishedWarehouseId,
              materialId: materialId2,
              skuId: skuB.id,
              qty: '{{trigger.data.qty}}',
              sourceObjectCode: 'office_purchase_order',
              sourceRecordId: '{{trigger.recordId}}',
            },
          },
        ],
        enabled: true,
      })
      .returning();
    expect(skuBAutomation?.id).toBeTruthy();
    const purchaseBEventReal = await insertFlowEvent(
      'office_purchase_order_flow_sku_b',
      skuBRecordId,
      'office_purchase_order',
      { qty: '4.5', sku_id: skuB.id },
    );
    const skuBOutcome = await automationService.handleEvent(purchaseBEventReal);
    expect(skuBOutcome).toMatchObject({ matched: 1, succeeded: 1, failed: 0 });

    balances = await balancesFor(materialId2);
    expect(balances).toHaveLength(2);
    const bySku = new Map(balances.map((row) => [row.skuId, row.qty]));
    expect(bySku.get(skuA.id)).toBe('7.0000');
    expect(bySku.get(skuB.id)).toBe('4.5000');
    ledger = await ledgerFor(materialId2);
    expect(ledger).toHaveLength(3);
    expect(ledger.filter((row) => row.skuId === skuA.id)).toHaveLength(2);
    expect(ledger.filter((row) => row.skuId === skuB.id)).toHaveLength(1);
    expect(ledger.find((row) => row.skuId === skuB.id)).toMatchObject({
      direction: 'in',
      qty: '4.5000',
      balanceAfter: '4.5000',
    });
  });
});