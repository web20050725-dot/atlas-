import { describe, expect, it } from 'vitest';
import { IMPLEMENTED_PAGES, MODULES } from '@/config/modules';
import { queryKeys } from '@/lib/query';

describe('WP-35 轻量 CRM 前端路由与查询键（CRM）', () => {
  it('注册轻量 CRM 模块与客户/业绩看板菜单', () => {
    const crm = MODULES.find((module) => module.key === 'crm');
    expect(crm?.label).toBe('轻量 CRM');
    expect(crm?.children.map((item) => item.path)).toEqual(['/crm', '/crm/performance']);
    expect(crm?.children.map((item) => item.permission)).toEqual([
      'obj:crm_lead:read',
      'report:dashboard:read',
    ]);
    for (const item of crm?.children ?? []) {
      expect(typeof IMPLEMENTED_PAGES[item.name]).toBe('function');
    }
  });

  it('CRM 查询键按汇总/公海/业绩/对象记录隔离', () => {
    expect(queryKeys.crm.all).toEqual(['crm']);
    expect(queryKeys.crm.summary).toEqual(['crm', 'summary']);
    expect(queryKeys.crm.publicPool).toEqual(['crm', 'public-pool']);
    expect(queryKeys.crm.performance).toEqual(['crm', 'performance']);
    expect(queryKeys.crm.records('crm_contract')).toEqual(['crm', 'records', 'crm_contract']);
  });
});