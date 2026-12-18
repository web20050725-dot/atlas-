import { describe, expect, it } from 'vitest';
import { IMPLEMENTED_PAGES, MODULES } from '@/config/modules';
import { queryKeys } from '@/lib/query';

describe('WP-36 HR 考勤绩效前端路由与查询键（HR）', () => {
  it('注册 HR 考勤绩效模块与考勤/绩效菜单', () => {
    const hr = MODULES.find((module) => module.key === 'hr');
    expect(hr?.label).toBe('HR 考勤绩效');
    expect(hr?.children.map((item) => item.path)).toEqual(['/hr/attendance', '/hr/performance']);
    expect(hr?.children.map((item) => item.permission)).toEqual([
      'obj:hr_attendance_group:read',
      'obj:hr_perf_plan:read',
    ]);
    for (const item of hr?.children ?? []) {
      expect(typeof IMPLEMENTED_PAGES[item.name]).toBe('function');
    }
  });

  it('HR 查询键按汇总/月度/余额/流水/分布/对象记录隔离', () => {
    expect(queryKeys.hr.all).toEqual(['hr']);
    expect(queryKeys.hr.summary).toEqual(['hr', 'summary']);
    expect(queryKeys.hr.monthly({ month: '2026-12' })).toEqual(['hr', 'monthly', { month: '2026-12' }]);
    expect(queryKeys.hr.balances({ employeeId: 'u1' })).toEqual(['hr', 'balances', { employeeId: 'u1' }]);
    expect(queryKeys.hr.ledger({ balanceId: 'b1' })).toEqual(['hr', 'ledger', { balanceId: 'b1' }]);
    expect(queryKeys.hr.distribution({ planId: 'p1' })).toEqual(['hr', 'distribution', { planId: 'p1' }]);
    expect(queryKeys.hr.records('hr_perf_evaluation')).toEqual(['hr', 'records', 'hr_perf_evaluation']);
  });
});