import type { TemplatePack } from './types';
import orgOfficeBase from '../packs/org_office_base.json';
import orgFactoryBase from '../packs/org_factory_base.json';
import officeExpense from '../packs/office_expense.json';
import officeLeave from '../packs/office_leave.json';
import officeOvertime from '../packs/office_overtime.json';
import officePurchaseOrder from '../packs/office_purchase_order.json';
import officePurchaseReq from '../packs/office_purchase_req.json';
import officeSeal from '../packs/office_seal.json';
import officeTicket from '../packs/office_ticket.json';
import officeTimesheet from '../packs/office_timesheet.json';
import officeTravel from '../packs/office_travel.json';
import factoryProduction from '../packs/factory_production.json';
import inventoryLinkage from '../packs/inventory_linkage.json';
import dashboardOffice from '../packs/dashboard_office_default.json';
import dashboardFactory from '../packs/dashboard_factory_default.json';
import presetSme from '../packs/preset_sme_general.json';
import presetTrading from '../packs/preset_trading.json';
import presetMachining from '../packs/preset_factory_machining.json';
import presetAssembly from '../packs/preset_factory_assembly.json';
import presetFood from '../packs/preset_factory_food.json';
import crmSales from '../packs/crm_sales.json';
import hrAttendance from '../packs/hr_attendance.json';
import hrPerformance from '../packs/hr_performance.json';

const packs = [
  orgOfficeBase,
  orgFactoryBase,
  officeExpense,
  officeLeave,
  officeOvertime,
  officePurchaseOrder,
  officePurchaseReq,
  officeSeal,
  officeTicket,
  officeTimesheet,
  officeTravel,
  factoryProduction,
  inventoryLinkage,
  dashboardOffice,
  dashboardFactory,
  presetSme,
  presetTrading,
  presetMachining,
  presetAssembly,
  presetFood,
  crmSales,
  hrAttendance,
  hrPerformance,
] as unknown as TemplatePack[];

export const TEMPLATE_PACKS: readonly TemplatePack[] = packs;

const registry = new Map(packs.map((pack) => [pack.code, pack]));

export function getTemplatePack(code: string): TemplatePack | undefined {
  return registry.get(code);
}

export function requireTemplatePack(code: string): TemplatePack {
  const pack = registry.get(code);
  if (!pack) throw new Error(`模板不存在：${code}`);
  return pack;
}

export function templateRegistry(): Map<string, TemplatePack> {
  return new Map(registry);
}

export function listTemplatePacks(): TemplatePack[] {
  return [...packs];
}

/** 递归列出模板的依赖与包含项，用于列表展示“将安装哪些模板”。 */
export function templateClosureCodes(code: string): string[] {
  const output: string[] = [];
  const seen = new Set<string>();
  const visit = (packCode: string): void => {
    if (seen.has(packCode)) return;
    const pack = registry.get(packCode);
    if (!pack) return;
    seen.add(packCode);
    for (const required of pack.requires ?? []) visit(required);
    for (const include of pack.includes ?? []) {
      visit(typeof include === 'string' ? include : include.code);
    }
    output.push(packCode);
  };
  visit(code);
  return output;
}
