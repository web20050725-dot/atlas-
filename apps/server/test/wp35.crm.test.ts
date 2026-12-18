import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateCondition } from '@atlas/expr';
import { ERROR_CODES } from '@atlas/shared-types';
import { compileTemplate, getTemplatePack, templateRegistry } from '@atlas/templates';
import {
  crmDuplicateCheckSchema,
  crmLeadConvertSchema,
  crmReleaseSchema,
} from '../src/modules/crm/crm.schemas';
import { crmPlugin } from '../src/plugins/crm/crm.plugin';

describe('WP-35 轻量 CRM 单测（CRM）', () => {
  it('expr 支持条件字段跨字段比较（valueField）用于开票金额校验', () => {
    const condition = { op: 'gt' as const, field: 'invoice_amount', valueField: 'contract_amount' };
    expect(evaluateCondition(condition, { invoice_amount: 10001, contract_amount: 10000 })).toBe(true);
    expect(evaluateCondition(condition, { invoice_amount: 10000, contract_amount: 10000 })).toBe(false);
    expect(evaluateCondition(condition, { invoice_amount: '120.50', contract_amount: 120 })).toBe(true);
    expect(evaluateCondition(condition, { invoice_amount: 80, contract_amount: '100.00' })).toBe(false);
    // 缺少比较字段时不误判
    expect(evaluateCondition(condition, { invoice_amount: 100 })).toBe(false);
  });

  it('CRM 业务模板包包含 8 个对象、合同审批流、6 条自动化与销售看板', () => {
    const pack = getTemplatePack('crm_sales');
    expect(pack).toBeTruthy();
    expect(pack?.category).toBe('crm');
    expect(pack?.requires).toEqual(['org_office_base']);
    expect(pack?.roles?.map((role) => role.code)).toEqual(['sales_rep', 'sales_manager']);

    const objectCodes = (pack?.objects ?? []).map((item) => item.code);
    expect(objectCodes).toEqual([
      'crm_lead',
      'crm_customer',
      'crm_contact',
      'crm_opportunity',
      'crm_followup',
      'crm_contract',
      'crm_payment',
      'crm_invoice',
    ]);

    const contractObject = pack?.objects?.find((item) => item.code === 'crm_contract');
    expect(contractObject?.flowCode).toBe('crm_contract_flow');
    const invoiceFields = pack?.objects?.find((item) => item.code === 'crm_invoice')?.schema.fields ?? [];
    expect(invoiceFields.find((field) => field.code === 'contract_amount')).toMatchObject({
      type: 'lookup',
      config: { relationField: 'contract_id', targetField: 'contract_amount' },
    });

    expect(pack?.flows?.map((flow) => flow.code)).toEqual(['crm_contract_flow']);
    const automationCodes = (pack?.automations ?? []).map((item) => item.code);
    expect(automationCodes).toEqual([
      'crm_followup_touch_customer',
      'crm_contract_approved_init',
      'crm_payment_aggregate_contract',
      'crm_payment_aggregate_contract_update',
      'crm_invoice_limit_create',
      'crm_invoice_limit_update',
    ]);
    const limit = pack?.automations?.find((item) => item.code === 'crm_invoice_limit_create');
    expect(limit?.triggerType).toBe('record.before_create');
    expect(limit?.conditionAst).toEqual({
      op: 'gt',
      field: 'invoice_amount',
      valueField: 'contract_amount',
    });
    expect(limit?.actions[0]).toMatchObject({ type: 'data.validate', field: 'invoice_amount' });

    const scopes = pack?.dataScopes ?? [];
    expect(scopes.find((item) => item.roleCode === 'sales_manager' && item.objectCode === 'crm_contract')?.scopeType).toBe('dept_sub');
    expect(scopes.find((item) => item.roleCode === 'sales_rep' && item.objectCode === 'crm_customer')?.scopeType).toBe('self');
    expect(scopes.find((item) => item.roleCode === 'gm' && item.objectCode === 'crm_contract')?.scopeType).toBe('all');

    const dashboard = pack?.dashboards?.[0];
    expect(dashboard?.code).toBe('dash_crm_sales');
    expect(dashboard?.roleCodes).toContain('sales_manager');
    const widgets = (dashboard?.layout.widgets as Array<{ type: string }>) ?? [];
    expect(widgets.map((widget) => widget.type)).toEqual(['metric', 'metric', 'funnel', 'bar', 'table', 'pie']);
  });

  it('模板编译展开 CRM 对象/权限/数据范围/自动化/看板为原子操作', () => {
    const pack = getTemplatePack('crm_sales')!;
    const compiled = compileTemplate(pack, {
      registry: templateRegistry(),
      installedCodes: ['org_office_base'],
    });
    expect(compiled.codes).toEqual(['crm_sales']);
    const ops = compiled.ops.map((op) => op.op);
    expect(ops.filter((op) => op === 'object.create')).toHaveLength(8);
    expect(ops).toContain('flow.upsert');
    expect(ops).toContain('automation.upsert');
    expect(ops).toContain('dashboard.upsert');
    expect(ops).toContain('role.create');
    expect(ops).toContain('role.perm.set');
    expect(ops).toContain('role.data_scope.set');
    const objectCreate = compiled.ops.find((op) => op.op === 'object.create' && (op as { code?: string }).code === 'crm_invoice');
    expect(objectCreate).toBeTruthy();
  });

  it('plugin_crm 元数据、含角色种子/默认设置/前置模板角色与动作声明', () => {
    expect(crmPlugin.code).toBe('plugin_crm');
    expect(crmPlugin.name).toBe('轻量 CRM');
    expect(crmPlugin.objects?.()).toEqual([]);
    expect(crmPlugin.requiresTemplateRoles).toEqual(['sales_rep', 'sales_manager']);
    expect(crmPlugin.roles?.().map((role) => `${role.code}:${role.permissions?.join(',')}`)).toEqual([
      'sales_rep:report:dashboard:read',
      'sales_manager:report:dashboard:read',
    ]);
    expect(crmPlugin.defaultSettings?.()).toEqual({
      recycleDays: 30,
      maxHold: 50,
      autoRecycleEnabled: true,
      followupReminderEnabled: true,
    });
    expect(crmPlugin.actions?.().map((action) => action.code).sort()).toEqual([
      'crm.check_duplicate',
      'crm.claim',
      'crm.contract.on_approved',
      'crm.contract.reconcile',
      'crm.followup.touch',
      'crm.lead.convert',
      'crm.performance.rank',
    ]);
  });

  it('CRM 请求校验与错误码/迁移契约', () => {
    expect(crmDuplicateCheckSchema.safeParse({}).success).toBe(false);
    expect(crmDuplicateCheckSchema.safeParse({ phone: '13800000001' }).success).toBe(true);
    expect(crmDuplicateCheckSchema.safeParse({ name: '客户', extra: true }).success).toBe(false);
    expect(crmLeadConvertSchema.safeParse({ customerName: '客户', opportunityAmount: '5000' }).success).toBe(true);
    expect(crmLeadConvertSchema.safeParse({ createOpportunity: 'no' }).success).toBe(false);
    expect(crmReleaseSchema.safeParse({ reason: '长期不跟进' }).success).toBe(true);
    expect(crmReleaseSchema.safeParse({ reason: 123 }).success).toBe(false);

    expect(ERROR_CODES.CRM_HOLD_LIMIT_EXCEEDED).toBe('CRM_HOLD_LIMIT_EXCEEDED');
    expect(ERROR_CODES.CRM_CUSTOMER_NOT_IN_POOL).toBe('CRM_CUSTOMER_NOT_IN_POOL');
    expect(ERROR_CODES.CRM_LEAD_ALREADY_CONVERTED).toBe('CRM_LEAD_ALREADY_CONVERTED');

    const sql = readFileSync(join(process.cwd(), 'drizzle', '0015-crm.sql'), 'utf8');
    const tables = [...sql.matchAll(/CREATE TABLE (\w+)/g)].map((match) => match[1]);
    expect(tables).toEqual(['crm_pool_logs', 'crm_lead_conversions', 'crm_followup_reminders']);
    expect(sql).toContain("CHECK (action IN ('claim', 'release', 'recycle', 'convert'))");
    expect(sql).toContain('CREATE UNIQUE INDEX ux_crm_lead_conversions_lead');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE');
  });
});