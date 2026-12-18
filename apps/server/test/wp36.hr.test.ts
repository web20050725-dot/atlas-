import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@atlas/shared-types';
import { compileTemplate, getTemplatePack, templateRegistry } from '@atlas/templates';
import {
  hrLeaveGrantSchema,
  hrPunchSchema,
  hrScheduleBatchSchema,
  hrSelfReviewSchema,
} from '../src/modules/hr/hr.schemas';
import { hrPlugin } from '../src/plugins/hr/hr.plugin';

describe('WP-36 HR 考勤绩效单测（HR）', () => {
  it('HR 考勤模板包含 10 个对象、3 条审批流、6 条自动化与月度考勤看板', () => {
    const pack = getTemplatePack('hr_attendance');
    expect(pack).toBeTruthy();
    expect(pack?.category).toBe('hr');
    expect(pack?.requires).toEqual(['org_office_base']);
    expect(pack?.roles?.map((role) => role.code)).toEqual(['hr_admin', 'hr_supervisor', 'hr_employee']);

    const objectCodes = (pack?.objects ?? []).map((item) => item.code);
    expect(objectCodes).toEqual([
      'hr_attendance_group',
      'hr_shift',
      'hr_schedule',
      'hr_attendance_record',
      'hr_leave_type',
      'hr_leave_balance',
      'hr_leave_request',
      'hr_overtime_request',
      'hr_makeup_request',
      'hr_monthly_attendance',
    ]);

    const leaveRequest = pack?.objects?.find((item) => item.code === 'hr_leave_request');
    expect(leaveRequest?.flowCode).toBe('hr_leave_flow');
    const fields = leaveRequest?.schema.fields ?? [];
    expect(fields.find((field) => field.code === 'available_days')).toMatchObject({
      type: 'lookup',
      config: { relationField: 'balance_id', targetField: 'remaining_days' },
    });

    expect(pack?.flows?.map((flow) => flow.code)).toEqual([
      'hr_leave_flow',
      'hr_overtime_flow',
      'hr_makeup_flow',
    ]);
    const automationCodes = (pack?.automations ?? []).map((item) => item.code);
    expect(automationCodes).toEqual([
      'hr_leave_balance_check_create',
      'hr_leave_balance_check_update',
      'hr_leave_approved_deduct_balance',
      'hr_overtime_approved_recalculate',
      'hr_makeup_approved_create_record',
    ]);
    const guard = pack?.automations?.find((item) => item.code === 'hr_leave_balance_check_create');
    expect(guard?.triggerType).toBe('record.before_create');
    expect(guard?.conditionAst).toEqual({
      op: 'gt',
      field: 'duration_days',
      valueField: 'available_days',
    });

    const scopes = pack?.dataScopes ?? [];
    expect(
      scopes.find((item) => item.roleCode === 'hr_supervisor' && item.objectCode === 'hr_attendance_record')
        ?.scopeType,
    ).toBe('dept_sub');
    expect(
      scopes.find((item) => item.roleCode === 'hr_employee' && item.objectCode === 'hr_leave_balance')
        ?.scopeType,
    ).toBe('self');
    expect(scopes.find((item) => item.roleCode === 'hr_admin' && item.objectCode === 'hr_schedule')?.scopeType).toBe(
      'all',
    );

    const dashboard = pack?.dashboards?.[0];
    expect(dashboard?.code).toBe('dash_hr_attendance');
    expect(dashboard?.roleCodes).toEqual(['hr_admin', 'hr_supervisor', 'hr_employee']);
    const widgets = (dashboard?.layout.widgets as Array<{ type: string }>) ?? [];
    expect(widgets.map((widget) => widget.type)).toEqual(['metric', 'metric', 'pie', 'table', 'table']);
  });

  it('HR 绩效模板包含 3 个对象、敏感字段 masked 权限与部门绩效分布看板', () => {
    const pack = getTemplatePack('hr_performance');
    expect(pack).toBeTruthy();
    expect(pack?.category).toBe('hr');
    expect(pack?.requires).toEqual(['org_office_base', 'hr_attendance']);
    expect((pack?.objects ?? []).map((item) => item.code)).toEqual([
      'hr_perf_metric',
      'hr_perf_plan',
      'hr_perf_evaluation',
    ]);
    const masked = pack?.fieldPermissions ?? [];
    expect(
      masked.find(
        (item) =>
          item.roleCode === 'hr_employee' &&
          item.objectCode === 'hr_perf_evaluation' &&
          item.fieldCode === 'base_salary',
      )?.access,
    ).toBe('masked');
    expect(
      masked.find(
        (item) =>
          item.roleCode === 'hr_supervisor' &&
          item.objectCode === 'hr_perf_evaluation' &&
          item.fieldCode === 'bonus_amount',
      )?.access,
    ).toBe('masked');
    expect(
      masked.filter(
        (item) =>
          item.roleCode === 'hr_employee' &&
          item.objectCode === 'hr_perf_plan' &&
          item.fieldCode === 'default_base_salary',
      )[0]?.access,
    ).toBe('masked');
    expect(pack?.dashboards?.[0]?.code).toBe('dash_hr_performance');
  });

  it('模板编译展开 HR 对象/角色/权限/数据范围/字段脱敏/自动化/看板为原子操作', () => {
    const att = compileTemplate(getTemplatePack('hr_attendance')!, {
      registry: templateRegistry(),
      installedCodes: ['org_office_base'],
    });
    expect(att.codes).toEqual(['hr_attendance']);
    const attOps = att.ops.map((op) => op.op);
    expect(attOps.filter((op) => op === 'object.create')).toHaveLength(10);
    expect(attOps.filter((op) => op === 'flow.upsert')).toHaveLength(3);
    expect(attOps.filter((op) => op === 'automation.upsert')).toHaveLength(5);
    expect(attOps).toContain('dashboard.upsert');
    expect(attOps).toContain('role.data_scope.set');
    expect(attOps).toContain('role.perm.set');

    const perf = compileTemplate(getTemplatePack('hr_performance')!, {
      registry: templateRegistry(),
      installedCodes: ['org_office_base', 'hr_attendance'],
    });
    expect(perf.codes).toEqual(['hr_performance']);
    const perfOps = perf.ops.map((op) => op.op);
    expect(perfOps.filter((op) => op === 'object.create')).toHaveLength(3);
    const fieldPermOps = perf.ops.filter((op) => op.op === 'role.field_perm.set') as Array<{
      access?: string;
      fieldCode?: string;
    }>;
    expect(fieldPermOps.length).toBeGreaterThanOrEqual(8);
    expect(fieldPermOps.some((op) => op.access === 'masked' && op.fieldCode === 'base_salary')).toBe(true);
  });

  it('plugin_hr 元数据、角色种子、默认设置与动作声明', () => {
    expect(hrPlugin.code).toBe('plugin_hr');
    expect(hrPlugin.name).toBe('HR 考勤与假期');
    expect(hrPlugin.objects?.()).toEqual([]);
    expect(hrPlugin.requiresTemplateRoles).toEqual(['hr_admin', 'hr_supervisor', 'hr_employee']);
    expect(hrPlugin.requiresTemplateHint).toContain('hr_attendance');
    expect(hrPlugin.roles?.().map((role) => `${role.code}:${role.permissions?.join(',')}`)).toEqual([
      'hr_admin:report:dashboard:read,org:user:read,org:tree:read',
      'hr_supervisor:report:dashboard:read,org:user:read,org:tree:read',
      'hr_employee:report:dashboard:read',
    ]);
    expect(hrPlugin.defaultSettings?.()).toEqual({
      defaultGeofenceRadiusM: 200,
      defaultLateToleranceMinutes: 5,
      defaultEarlyToleranceMinutes: 5,
      allowOutsideAsFieldDefault: true,
      performanceDistributionEnabled: true,
    });
    expect(hrPlugin.actions?.().map((action) => action.code).sort()).toEqual([
      'hr.attendance.monthly.recalculate',
      'hr.leave.on_approved',
      'hr.makeup.on_approved',
      'hr.overtime.on_approved',
      'hr.performance.distribution',
    ]);
  });

  it('HR 请求校验、错误码与只追加账本迁移契约', () => {
    expect(hrPunchSchema.safeParse({ punchType: 'clock_in' }).success).toBe(true);
    expect(
      hrPunchSchema.safeParse({ punchType: 'clock_in', latitude: 22.54, longitude: 114.05 }).success,
    ).toBe(true);
    expect(hrPunchSchema.safeParse({ punchType: 'break' }).success).toBe(false);
    expect(
      hrScheduleBatchSchema.safeParse({
        employeeId: '00000000-0000-4000-8000-000000000000',
        attendanceGroupId: '00000000-0000-4000-8000-000000000001',
        shiftId: '00000000-0000-4000-8000-000000000002',
        startDate: '2026-12-01',
        endDate: '2026-12-31',
      }).success,
    ).toBe(true);
    expect(
      hrScheduleBatchSchema.safeParse({
        employeeId: '00000000-0000-4000-8000-000000000000',
        attendanceGroupId: '00000000-0000-4000-8000-000000000001',
        shiftId: '00000000-0000-4000-8000-000000000002',
        startDate: '2026-12-31',
        endDate: '2026-12-01',
      }).success,
    ).toBe(false);
    expect(hrLeaveGrantSchema.safeParse({ employeeId: 'a', leaveTypeId: 'b', days: 5 }).success).toBe(false);
    expect(hrSelfReviewSchema.safeParse({ selfScore: 88.5 }).success).toBe(true);
    expect(hrSelfReviewSchema.safeParse({ selfScore: 120 }).success).toBe(false);

    expect(ERROR_CODES.HR_LOCATION_REQUIRED).toBe('HR_LOCATION_REQUIRED');
    expect(ERROR_CODES.HR_OUTSIDE_GEOFENCE).toBe('HR_OUTSIDE_GEOFENCE');
    expect(ERROR_CODES.HR_WIFI_MISMATCH).toBe('HR_WIFI_MISMATCH');
    expect(ERROR_CODES.HR_BALANCE_INSUFFICIENT).toBe('HR_BALANCE_INSUFFICIENT');
    expect(ERROR_CODES.HR_EVALUATION_STATE_INVALID).toBe('HR_EVALUATION_STATE_INVALID');

    const sql = readFileSync(join(process.cwd(), 'drizzle', '0016-hr.sql'), 'utf8');
    expect(sql).toContain('CREATE TABLE hr_leave_ledger');
    expect(sql).toContain("CHECK (entry_type IN ('grant', 'adjust', 'deduct', 'refund'))");
    expect(sql).toContain('CREATE UNIQUE INDEX ux_hr_leave_ledger_request');
    expect(sql).toContain('CREATE TRIGGER trg_hr_leave_ledger_append_only');
    expect(sql).toContain('REVOKE UPDATE, DELETE ON TABLE hr_leave_ledger FROM %I');
    expect(sql).toContain('GRANT SELECT, INSERT ON TABLE hr_leave_ledger TO %I');
  });
});