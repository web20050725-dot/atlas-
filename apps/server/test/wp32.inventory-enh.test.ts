import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileTemplate, getTemplatePack, templateRegistry } from '@atlas/templates';
import { inventoryPlugin } from '../src/plugins/inventory/inventory.plugin';

describe('WP-32 库存插件进阶基础契约', () => {
  it('插件版本与对象/动作扩展包含 SKU、调拨、形态转换与成本动作', () => {
    expect(inventoryPlugin.version).toBe('1.1.0');
    const codes = inventoryPlugin.objects().map((item) => item.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'inv_warehouse',
        'inv_sku',
        'inv_inbound',
        'inv_outbound',
        'inv_stocktake',
        'inv_transfer',
        'inv_convert',
      ]),
    );
    const inbound = inventoryPlugin.objects().find((item) => item.code === 'inv_inbound');
    const inboundFields = (inbound?.schema.fields as Array<{ code: string }>) ?? [];
    expect(inboundFields.map((field) => field.code)).toEqual(
      expect.arrayContaining(['sku_id', 'quality']),
    );
    const transfer = inventoryPlugin.objects().find((item) => item.code === 'inv_transfer');
    const transferFields = (transfer?.schema.fields as Array<{ code: string }>) ?? [];
    expect(transferFields.map((field) => field.code)).toEqual(
      expect.arrayContaining(['from_warehouse_id', 'to_warehouse_id', 'sku_id', 'qty']),
    );
    const actions = inventoryPlugin.actions().map((item) => item.code);
    expect(actions).toEqual(
      expect.arrayContaining([
        'inventory.in',
        'inventory.out',
        'inventory.stocktake',
        'inventory.transfer',
        'inventory.convert',
      ]),
    );
  });

  it('库存联动模板展开采购/生产审批通过 plugin.invoke 自动入库字段与自动化', () => {
    const pack = getTemplatePack('inventory_linkage');
    expect(pack).toBeTruthy();
    const compiled = compileTemplate(pack!, { registry: templateRegistry() });
    expect(compiled.codes).toEqual(
      expect.arrayContaining(['inventory_linkage', 'office_purchase_order', 'factory_production']),
    );
    const purchaseFields = compiled.ops
      .filter((op) => op.op === 'field.add' && op.objectCode === 'office_purchase_order')
      .map((op) => (op.op === 'field.add' ? op.field.code : ''));
    expect(purchaseFields).toEqual(
      expect.arrayContaining(['warehouse_id', 'material_id', 'sku_id', 'qty']),
    );
    const reportFields = compiled.ops
      .filter((op) => op.op === 'field.add' && op.objectCode === 'mfg_production_report')
      .map((op) => (op.op === 'field.add' ? op.field.code : ''));
    expect(reportFields).toEqual(expect.arrayContaining(['warehouse_id', 'material_id', 'sku_id']));
    const automationOps = compiled.ops.filter((op) => op.op === 'automation.upsert');
    const purchaseAutomation = automationOps.find(
      (op) => op.op === 'automation.upsert' && op.code === 'inv_purchase_order_in',
    );
    const reportAutomation = automationOps.find(
      (op) => op.op === 'automation.upsert' && op.code === 'inv_production_report_in',
    );
    expect(purchaseAutomation?.op === 'automation.upsert' && purchaseAutomation.triggerType).toBe(
      'flow.approved',
    );
    expect(
      purchaseAutomation?.op === 'automation.upsert' &&
        JSON.stringify(purchaseAutomation.actions),
    ).toContain('plugin.invoke');
    expect(purchaseAutomation?.op === 'automation.upsert' && purchaseAutomation.triggerConfig).toEqual({
      flowCode: 'office_purchase_order_flow',
    });
    expect(reportAutomation?.op === 'automation.upsert' && reportAutomation.triggerConfig).toEqual({
      flowCode: 'mfg_report_flow',
    });
  });

  it('迁移 0012 包含 SKU/质量维度、幂等唯一索引、调拨/转换方向与安全库存表', () => {
    const sql = readFileSync(
      join(__dirname, '../drizzle/0012-inventory-advanced.sql'),
      'utf8',
    );
    expect(sql).toContain('inv_balances_scope_unique');
    expect(sql).toContain('COALESCE(sku_id');
    expect(sql).toContain('transfer_out');
    expect(sql).toContain('convert_in');
    expect(sql).toContain('idempotency_key');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS inv_stock_limits');
    expect(sql).toContain('last_alert_type');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE inv_stock_limits');
  });
});