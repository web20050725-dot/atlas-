import { delay, http, HttpResponse } from 'msw';
import { mockMeta } from './data';
import type {
  HrDistributionResult,
  HrLeaveBalanceItem,
  HrLeaveLedgerItem,
  HrMonthlyItem,
  HrRecordView,
  HrSummary,
} from '@/features/hr/api';

function ok<T>(data: T, status = 200) {
  return HttpResponse.json({ data, meta: mockMeta }, { status });
}

const nowIso = () => new Date().toISOString();
const thisMonth = () => new Date().toISOString().slice(0, 7);
const thisYear = () => new Date().getFullYear();

const mockGroups: HrRecordView[] = [
  {
    id: 'grp-1',
    objectCode: 'hr_attendance_group',
    serialNo: 'KQZ-001',
    title: '总部行政标准班考勤组',
    status: 'active',
    version: 1,
    data: { name: '总部行政标准班考勤组', geofence_radius_m: 300 },
    ownerUserId: null,
    ownerOrgId: 'org-1',
    createdAt: '2026-09-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
  },
  {
    id: 'grp-2',
    objectCode: 'hr_attendance_group',
    serialNo: 'KQZ-002',
    title: '制造一部两班倒考勤组',
    status: 'active',
    version: 1,
    data: { name: '制造一部两班倒考勤组', geofence_radius_m: 500 },
    ownerUserId: null,
    ownerOrgId: 'org-2',
    createdAt: '2026-09-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
  },
];

const mockShifts: HrRecordView[] = [
  {
    id: 'shift-1',
    objectCode: 'hr_shift',
    serialNo: 'BC-001',
    title: '行政白班（09:00 - 18:00）',
    status: 'active',
    version: 1,
    data: { name: '行政白班', start_time: '09:00', end_time: '18:00' },
    ownerUserId: null,
    ownerOrgId: null,
    createdAt: '2026-09-01T08:00:00.000Z',
    updatedAt: '2026-09-01T08:00:00.000Z',
  },
  {
    id: 'shift-2',
    objectCode: 'hr_shift',
    serialNo: 'BC-002',
    title: '车间早班（08:00 - 17:00）',
    status: 'active',
    version: 1,
    data: { name: '车间早班', start_time: '08:00', end_time: '17:00' },
    ownerUserId: null,
    ownerOrgId: null,
    createdAt: '2026-09-01T08:00:00.000Z',
    updatedAt: '2026-09-01T08:00:00.000Z',
  },
];

const mockLeaveTypes: HrRecordView[] = [
  {
    id: 'lt-annual',
    objectCode: 'hr_leave_type',
    serialNo: 'JQ-001',
    title: '带薪年假',
    status: 'active',
    version: 1,
    data: { code: 'annual', name: '带薪年假' },
    ownerUserId: null,
    ownerOrgId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'lt-comp',
    objectCode: 'hr_leave_type',
    serialNo: 'JQ-002',
    title: '加班调休假',
    status: 'active',
    version: 1,
    data: { code: 'comp', name: '加班调休假' },
    ownerUserId: null,
    ownerOrgId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'lt-sick',
    objectCode: 'hr_leave_type',
    serialNo: 'JQ-003',
    title: '带薪病假',
    status: 'active',
    version: 1,
    data: { code: 'sick', name: '带薪病假' },
    ownerUserId: null,
    ownerOrgId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

const mockMonthly: HrMonthlyItem[] = [
  {
    id: 'm-1',
    employeeId: 'p-1',
    employeeName: '陈建国',
    deptId: 'org-1',
    deptName: 'Atlas 集团',
    month: thisMonth(),
    plannedDays: 22,
    attendedDays: 21,
    lateCount: 0,
    earlyCount: 0,
    missedCount: 0,
    exceptionCount: 0,
    fieldCount: 2,
    leaveDays: 1,
    overtimeHours: 6.5,
    version: 1,
    updatedAt: nowIso(),
  },
  {
    id: 'm-2',
    employeeId: 'p-2',
    employeeName: '林致远',
    deptId: 'org-2',
    deptName: '制造一部',
    month: thisMonth(),
    plannedDays: 22,
    attendedDays: 22,
    lateCount: 1,
    earlyCount: 0,
    missedCount: 0,
    exceptionCount: 1,
    fieldCount: 0,
    leaveDays: 0,
    overtimeHours: 14,
    version: 1,
    updatedAt: nowIso(),
  },
  {
    id: 'm-3',
    employeeId: 'p-3',
    employeeName: '周明',
    deptId: 'org-2',
    deptName: '制造一部',
    month: thisMonth(),
    plannedDays: 22,
    attendedDays: 20,
    lateCount: 0,
    earlyCount: 1,
    missedCount: 0,
    exceptionCount: 1,
    fieldCount: 1,
    leaveDays: 2,
    overtimeHours: 8,
    version: 1,
    updatedAt: nowIso(),
  },
  {
    id: 'm-4',
    employeeId: 'p-4',
    employeeName: '陈雪',
    deptId: 'org-3',
    deptName: '销售与客户部',
    month: thisMonth(),
    plannedDays: 22,
    attendedDays: 22,
    lateCount: 0,
    earlyCount: 0,
    missedCount: 0,
    exceptionCount: 0,
    fieldCount: 5,
    leaveDays: 0,
    overtimeHours: 4,
    version: 1,
    updatedAt: nowIso(),
  },
];

const mockBalances: HrLeaveBalanceItem[] = [
  {
    id: 'bal-1',
    employeeId: 'p-1',
    employeeName: '陈建国',
    leaveTypeId: 'lt-annual',
    leaveTypeName: '带薪年假',
    year: thisYear(),
    totalDays: 10,
    usedDays: 3,
    remainingDays: 7,
    status: 'active',
    version: 1,
    updatedAt: nowIso(),
  },
  {
    id: 'bal-2',
    employeeId: 'p-2',
    employeeName: '林致远',
    leaveTypeId: 'lt-annual',
    leaveTypeName: '带薪年假',
    year: thisYear(),
    totalDays: 10,
    usedDays: 5,
    remainingDays: 5,
    status: 'active',
    version: 1,
    updatedAt: nowIso(),
  },
  {
    id: 'bal-3',
    employeeId: 'p-2',
    employeeName: '林致远',
    leaveTypeId: 'lt-comp',
    leaveTypeName: '加班调休假',
    year: thisYear(),
    totalDays: 4,
    usedDays: 1.5,
    remainingDays: 2.5,
    status: 'active',
    version: 1,
    updatedAt: nowIso(),
  },
  {
    id: 'bal-4',
    employeeId: 'p-3',
    employeeName: '周明',
    leaveTypeId: 'lt-annual',
    leaveTypeName: '带薪年假',
    year: thisYear(),
    totalDays: 5,
    usedDays: 2,
    remainingDays: 3,
    status: 'active',
    version: 1,
    updatedAt: nowIso(),
  },
];

const mockLedgers: HrLeaveLedgerItem[] = [
  {
    id: 'led-1',
    balanceId: 'bal-1',
    employeeId: 'p-1',
    employeeName: '陈建国',
    leaveTypeId: 'lt-annual',
    requestId: null,
    entryType: 'grant',
    changeDays: 10,
    balanceAfter: 10,
    reason: '年度带薪年假自动发放',
    actorId: 'u_demo_admin',
    actorName: '演示管理员',
    detail: null,
    createdAt: '2026-01-02T09:00:00.000Z',
  },
  {
    id: 'led-2',
    balanceId: 'bal-1',
    employeeId: 'p-1',
    employeeName: '陈建国',
    leaveTypeId: 'lt-annual',
    requestId: 'req-101',
    entryType: 'deduct',
    changeDays: -3,
    balanceAfter: 7,
    reason: '请假审批单扣减（QJ-20261008-001）',
    actorId: 'p-1',
    actorName: '陈建国',
    detail: null,
    createdAt: '2026-10-08T10:30:00.000Z',
  },
  {
    id: 'led-3',
    balanceId: 'bal-2',
    employeeId: 'p-2',
    employeeName: '林致远',
    leaveTypeId: 'lt-annual',
    requestId: null,
    entryType: 'grant',
    changeDays: 10,
    balanceAfter: 10,
    reason: '年度带薪年假自动发放',
    actorId: 'u_demo_admin',
    actorName: '演示管理员',
    detail: null,
    createdAt: '2026-01-02T09:00:00.000Z',
  },
];

const mockPlans: HrRecordView[] = [
  {
    id: 'plan-1',
    objectCode: 'hr_perf_plan',
    serialNo: 'JX-2026Q4',
    title: '2026 Q4 季度全员绩效考核计划',
    status: 'published',
    version: 1,
    data: { period: thisMonth(), status: 'published', scope_dept: '全公司' },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-1',
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
  },
  {
    id: 'plan-2',
    objectCode: 'hr_perf_plan',
    serialNo: 'JX-2027Q1',
    title: '2027 Q1 制造中心专项绩效考核计划',
    status: 'draft',
    version: 1,
    data: { period: '2027-01', status: 'draft', scope_dept: '制造一部' },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-2',
    createdAt: '2026-12-15T14:00:00.000Z',
    updatedAt: '2026-12-15T14:00:00.000Z',
  },
];

const mockMetrics: HrRecordView[] = [
  {
    id: 'met-1',
    objectCode: 'hr_perf_metric',
    serialNo: 'ZB-001',
    title: '订单按期交付率（权重 40%）',
    status: 'active',
    version: 1,
    data: { weight: 40, target: '≥ 98%' },
    ownerUserId: null,
    ownerOrgId: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
  },
  {
    id: 'met-2',
    objectCode: 'hr_perf_metric',
    serialNo: 'ZB-002',
    title: '一次合格良率与品质达标（权重 35%）',
    status: 'active',
    version: 1,
    data: { weight: 35, target: '≥ 99.0%' },
    ownerUserId: null,
    ownerOrgId: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
  },
  {
    id: 'met-3',
    objectCode: 'hr_perf_metric',
    serialNo: 'ZB-003',
    title: '跨部门协同与降本提案（权重 25%）',
    status: 'active',
    version: 1,
    data: { weight: 25, target: '≥ 2 项落地' },
    ownerUserId: null,
    ownerOrgId: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
  },
];

const mockEvaluations: HrRecordView[] = [
  {
    id: 'eval-1',
    objectCode: 'hr_perf_evaluation',
    serialNo: 'KH-001',
    title: '林致远 · 2026 Q4 季度绩效考核',
    status: 'active',
    version: 1,
    data: {
      period: thisMonth(),
      status: 'archived',
      self_score: 90,
      manager_score: 92,
      final_grade: 'A',
      base_salary: '18,500',
      bonus_amount: '6,200',
    },
    ownerUserId: 'p-2',
    ownerOrgId: 'org-2',
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-16T15:00:00.000Z',
  },
  {
    id: 'eval-2',
    objectCode: 'hr_perf_evaluation',
    serialNo: 'KH-002',
    title: '周明 · 2026 Q4 季度绩效考核',
    status: 'active',
    version: 1,
    data: {
      period: thisMonth(),
      status: 'manager_reviewed',
      self_score: 86,
      manager_score: 84,
      final_grade: 'B',
      base_salary: '13,200',
      bonus_amount: '3,600',
    },
    ownerUserId: 'p-3',
    ownerOrgId: 'org-2',
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-17T11:20:00.000Z',
  },
  {
    id: 'eval-3',
    objectCode: 'hr_perf_evaluation',
    serialNo: 'KH-003',
    title: '陈雪 · 2026 Q4 季度绩效考核',
    status: 'active',
    version: 1,
    data: {
      period: thisMonth(),
      status: 'self_submitted',
      self_score: 88,
      manager_score: '',
      final_grade: '',
      base_salary: '***',
      bonus_amount: '***',
    },
    ownerUserId: 'p-4',
    ownerOrgId: 'org-3',
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-18T09:15:00.000Z',
  },
  {
    id: 'eval-4',
    objectCode: 'hr_perf_evaluation',
    serialNo: 'KH-004',
    title: '演示管理员 · 2026 Q4 季度绩效考核',
    status: 'active',
    version: 1,
    data: {
      period: thisMonth(),
      status: 'pending',
      self_score: '',
      manager_score: '',
      final_grade: '',
      base_salary: '22,000',
      bonus_amount: '—',
    },
    ownerUserId: 'u_demo_admin',
    ownerOrgId: 'org-1',
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
  },
];

const HR_RECORD_MAP: Record<string, HrRecordView[]> = {
  hr_attendance_group: mockGroups,
  hr_shift: mockShifts,
  hr_leave_type: mockLeaveTypes,
  hr_perf_plan: mockPlans,
  hr_perf_evaluation: mockEvaluations,
  hr_perf_metric: mockMetrics,
};

function calcGrade(score: number): string {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 60) return 'C';
  return 'D';
}

export const hrHandlers = [
  /* HR 专用业务对象查询（优先于通用 :objectCode 路由） */
  ...Object.keys(HR_RECORD_MAP).map((code) =>
    http.post(`/api/v1/records/${code}/query`, async () => {
      await delay(60);
      const items = HR_RECORD_MAP[code] ?? [];
      return ok({ items, total: items.length, page: 1, pageSize: 100 });
    }),
  ),

  http.get('/api/v1/plugins/plugin_hr/summary', async () => {
    await delay(60);
    const summary: HrSummary = {
      enabled: true,
      settings: {
        defaultGeofenceRadiusM: 300,
        defaultLateToleranceMinutes: 5,
        defaultEarlyToleranceMinutes: 5,
        allowOutsideAsFieldDefault: true,
        performanceDistributionEnabled: true,
      },
      counts: {
        hr_monthly_attendance: mockMonthly.length,
        hr_leave_balance: mockBalances.length,
        hr_perf_evaluation: mockEvaluations.length,
      },
      ledgerEntries: mockLedgers.length,
    };
    return ok(summary);
  }),

  http.get('/api/v1/plugins/plugin_hr/attendance/monthly', async ({ request }) => {
    await delay(80);
    const url = new URL(request.url);
    const month = url.searchParams.get('month') ?? thisMonth();
    const totals = mockMonthly.reduce(
      (acc, item) => ({
        plannedDays: acc.plannedDays + item.plannedDays,
        attendedDays: acc.attendedDays + item.attendedDays,
        lateCount: acc.lateCount + item.lateCount,
        earlyCount: acc.earlyCount + item.earlyCount,
        missedCount: acc.missedCount + item.missedCount,
        exceptionCount: acc.exceptionCount + item.exceptionCount,
        fieldCount: acc.fieldCount + item.fieldCount,
        leaveDays: acc.leaveDays + item.leaveDays,
        overtimeHours: Number((acc.overtimeHours + item.overtimeHours).toFixed(1)),
      }),
      {
        plannedDays: 0,
        attendedDays: 0,
        lateCount: 0,
        earlyCount: 0,
        missedCount: 0,
        exceptionCount: 0,
        fieldCount: 0,
        leaveDays: 0,
        overtimeHours: 0,
      },
    );
    return ok({
      month,
      items: mockMonthly.map((item) => ({ ...item, month })),
      totals,
      scope: { unrestricted: true, orgIds: [] },
    });
  }),

  http.post('/api/v1/plugins/plugin_hr/attendance/punch', async () => {
    await delay(100);
    return ok({
      record: mockGroups[0],
      result: 'normal',
      isField: false,
      locationStatus: 'inside',
      exceptionReason: null,
      monthly: mockMonthly[0],
    });
  }),

  http.post('/api/v1/plugins/plugin_hr/attendance/schedules/batch', async () => {
    await delay(100);
    return ok({ created: 20, skipped: 2, items: [] });
  }),

  http.get('/api/v1/plugins/plugin_hr/leaves/balances', async ({ request }) => {
    await delay(70);
    const url = new URL(request.url);
    const employeeId = url.searchParams.get('employeeId');
    const items = employeeId ? mockBalances.filter((b) => b.employeeId === employeeId) : mockBalances;
    return ok({ items });
  }),

  http.post('/api/v1/plugins/plugin_hr/leaves/balances/grant', async ({ request }) => {
    await delay(90);
    const body = (await request.json()) as {
      employeeId: string;
      leaveTypeId: string;
      year?: number;
      days: number;
      reason?: string;
    };
    const leaveType = mockLeaveTypes.find((t) => t.id === body.leaveTypeId);
    let balance = mockBalances.find(
      (b) => b.employeeId === body.employeeId && b.leaveTypeId === body.leaveTypeId,
    );
    if (!balance) {
      balance = {
        id: `bal-${Date.now().toString(36)}`,
        employeeId: body.employeeId,
        employeeName: '员工',
        leaveTypeId: body.leaveTypeId,
        leaveTypeName: leaveType?.title ?? '带薪假期',
        year: body.year ?? thisYear(),
        totalDays: body.days,
        usedDays: 0,
        remainingDays: body.days,
        status: 'active',
        version: 1,
        updatedAt: nowIso(),
      };
      mockBalances.unshift(balance);
    } else {
      balance.totalDays += body.days;
      balance.remainingDays += body.days;
      balance.updatedAt = nowIso();
    }
    const ledger: HrLeaveLedgerItem = {
      id: `led-${Date.now().toString(36)}`,
      balanceId: balance.id,
      employeeId: balance.employeeId,
      employeeName: balance.employeeName,
      leaveTypeId: balance.leaveTypeId,
      requestId: null,
      entryType: 'grant',
      changeDays: body.days,
      balanceAfter: balance.remainingDays,
      reason: body.reason || '手工发放假期额度',
      actorId: 'u_demo_admin',
      actorName: '演示管理员',
      detail: null,
      createdAt: nowIso(),
    };
    mockLedgers.unshift(ledger);
    return ok({ duplicate: false, balance, ledger });
  }),

  http.get('/api/v1/plugins/plugin_hr/leaves/ledger', async ({ request }) => {
    await delay(70);
    const url = new URL(request.url);
    const balanceId = url.searchParams.get('balanceId');
    const items = balanceId ? mockLedgers.filter((l) => l.balanceId === balanceId) : mockLedgers;
    return ok({ items });
  }),

  http.post('/api/v1/plugins/plugin_hr/performance/plans/:id/publish', async ({ params }) => {
    await delay(90);
    const plan = mockPlans.find((p) => p.id === params.id);
    if (plan) {
      plan.status = 'published';
      plan.data = { ...plan.data, status: 'published' };
    }
    return ok({
      planId: String(params.id),
      status: 'published',
      period: String(plan?.data.period ?? thisMonth()),
      scopeDeptId: 'org-1',
      createdCount: 6,
      evaluations: [],
    });
  }),

  http.post('/api/v1/plugins/plugin_hr/performance/evaluations/:id/self-review', async ({ params, request }) => {
    await delay(80);
    const body = (await request.json()) as { selfScore: number };
    const found = mockEvaluations.find((e) => e.id === params.id);
    if (found) {
      found.data = { ...found.data, self_score: body.selfScore, status: 'self_submitted' };
      return ok(found);
    }
    return HttpResponse.json({ error: { message: '考核单不存在' } }, { status: 404 });
  }),

  http.post('/api/v1/plugins/plugin_hr/performance/evaluations/:id/manager-review', async ({ params, request }) => {
    await delay(80);
    const body = (await request.json()) as { managerScore: number };
    const found = mockEvaluations.find((e) => e.id === params.id);
    if (found) {
      found.data = {
        ...found.data,
        manager_score: body.managerScore,
        final_grade: calcGrade(body.managerScore),
        status: 'manager_reviewed',
      };
      return ok(found);
    }
    return HttpResponse.json({ error: { message: '考核单不存在' } }, { status: 404 });
  }),

  http.post('/api/v1/plugins/plugin_hr/performance/evaluations/:id/appeal', async ({ params }) => {
    await delay(80);
    const found = mockEvaluations.find((e) => e.id === params.id);
    if (found) {
      found.data = { ...found.data, status: 'appealed' };
      return ok(found);
    }
    return HttpResponse.json({ error: { message: '考核单不存在' } }, { status: 404 });
  }),

  http.post('/api/v1/plugins/plugin_hr/performance/evaluations/:id/resolve-appeal', async ({ params, request }) => {
    await delay(80);
    const body = (await request.json()) as { finalScore?: number };
    const found = mockEvaluations.find((e) => e.id === params.id);
    if (found) {
      const score = body.finalScore ?? Number(found.data.manager_score || 85);
      found.data = {
        ...found.data,
        manager_score: score,
        final_grade: calcGrade(score),
        status: 'manager_reviewed',
      };
      return ok(found);
    }
    return HttpResponse.json({ error: { message: '考核单不存在' } }, { status: 404 });
  }),

  http.post('/api/v1/plugins/plugin_hr/performance/evaluations/:id/archive', async ({ params }) => {
    await delay(80);
    const found = mockEvaluations.find((e) => e.id === params.id);
    if (found) {
      found.data = { ...found.data, status: 'archived' };
      return ok(found);
    }
    return HttpResponse.json({ error: { message: '考核单不存在' } }, { status: 404 });
  }),

  http.get('/api/v1/plugins/plugin_hr/performance/distribution', async () => {
    await delay(80);
    const result: HrDistributionResult = {
      planId: 'plan-1',
      deptId: null,
      total: 24,
      averageScore: 86.4,
      grades: { A: 6, B: 12, C: 5, D: 1 },
      departments: [
        { deptId: 'org-2', deptName: '制造一部', total: 12, averageScore: 87.2, grades: { A: 3, B: 6, C: 3, D: 0 } },
        { deptId: 'org-3', deptName: '销售与客户部', total: 7, averageScore: 85.8, grades: { A: 2, B: 4, C: 1, D: 0 } },
        { deptId: 'org-1', deptName: '总部运营', total: 5, averageScore: 85.0, grades: { A: 1, B: 2, C: 1, D: 1 } },
      ],
      scope: { unrestricted: true, orgIds: [] },
    };
    return ok(result);
  }),
];
