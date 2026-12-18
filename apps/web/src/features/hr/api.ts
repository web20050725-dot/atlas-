import { http } from '@/lib/http';

export interface HrSummary {
  enabled: boolean;
  settings: {
    defaultGeofenceRadiusM: number;
    defaultLateToleranceMinutes: number;
    defaultEarlyToleranceMinutes: number;
    allowOutsideAsFieldDefault: boolean;
    performanceDistributionEnabled: boolean;
  };
  counts: Record<string, number>;
  ledgerEntries: number;
}

export interface HrRecordView {
  id: string;
  objectCode: string;
  serialNo: string | null;
  title: string;
  status: string;
  flowStatus?: string;
  version: number;
  data: Record<string, unknown>;
  ownerUserId: string | null;
  ownerOrgId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HrRecordQueryResult {
  items: HrRecordView[];
  total: number;
  page: number;
  pageSize: number;
}

export interface HrMonthlyStats {
  plannedDays: number;
  attendedDays: number;
  lateCount: number;
  earlyCount: number;
  missedCount: number;
  exceptionCount: number;
  fieldCount: number;
  leaveDays: number;
  overtimeHours: number;
}

export interface HrMonthlyItem extends HrMonthlyStats {
  id: string;
  employeeId: string;
  employeeName: string;
  deptId: string | null;
  deptName: string | null;
  month: string;
  version: number;
  updatedAt: string;
}

export interface HrMonthlyResult {
  month: string;
  items: HrMonthlyItem[];
  totals: HrMonthlyStats;
  scope: { unrestricted: boolean; orgIds: string[] };
}

export interface HrLeaveBalanceItem {
  id: string;
  employeeId: string;
  employeeName: string;
  leaveTypeId: string;
  leaveTypeName: string;
  year: number;
  totalDays: number;
  usedDays: number;
  remainingDays: number;
  status: string;
  version: number;
  updatedAt: string;
}

export interface HrLeaveLedgerItem {
  id: string;
  balanceId: string;
  employeeId: string;
  employeeName: string;
  leaveTypeId: string;
  requestId: string | null;
  entryType: string;
  changeDays: number;
  balanceAfter: number;
  reason: string;
  actorId: string | null;
  actorName: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface HrDistributionResult {
  planId: string | null;
  deptId: string | null;
  total: number;
  averageScore: number;
  grades: Record<string, number>;
  departments: Array<{
    deptId: string;
    deptName: string;
    total: number;
    averageScore: number;
    grades: Record<string, number>;
  }>;
  scope: { unrestricted: boolean; orgIds: string[] };
}

export const hrApi = {
  summary() {
    return http.get<HrSummary>('/plugins/plugin_hr/summary');
  },
  punch(payload: {
    groupId?: string;
    workDate?: string;
    punchType: 'clock_in' | 'clock_out';
    punchAt?: string;
    latitude?: number;
    longitude?: number;
    wifiSsid?: string;
    remark?: string;
  }) {
    return http.post<{
      record: HrRecordView;
      result: string;
      isField: boolean;
      locationStatus: string;
      exceptionReason: string | null;
      monthly: HrMonthlyItem;
    }>('/plugins/plugin_hr/attendance/punch', payload);
  },
  batchSchedules(payload: {
    employeeId: string;
    attendanceGroupId: string;
    shiftId: string;
    startDate: string;
    endDate: string;
    weekdays?: number[];
    cycleCode?: string;
    cycleType?: 'weekly' | 'monthly' | 'custom';
  }) {
    return http.post<{ created: number; skipped: number; items: Array<{ id: string; scheduleDate: string }> }>(
      '/plugins/plugin_hr/attendance/schedules/batch',
      payload,
    );
  },
  monthly(params: { month?: string; employeeId?: string } = {}) {
    const search = new URLSearchParams();
    if (params.month) search.set('month', params.month);
    if (params.employeeId) search.set('employeeId', params.employeeId);
    const qs = search.toString();
    return http.get<HrMonthlyResult>(`/plugins/plugin_hr/attendance/monthly${qs ? `?${qs}` : ''}`);
  },
  grantLeave(payload: {
    employeeId: string;
    leaveTypeId: string;
    year?: number;
    days: number;
    reason?: string;
  }) {
    return http.post<{
      duplicate: boolean;
      balance: {
        id: string;
        employeeId: string;
        leaveTypeId: string;
        leaveTypeName: string;
        year: number;
        totalDays: number;
        usedDays: number;
        remainingDays: number;
        version: number;
      };
      ledger: {
        id: string;
        entryType: string;
        changeDays: number;
        balanceAfter: number;
        reason: string;
        createdAt: string;
      };
    }>('/plugins/plugin_hr/leaves/balances/grant', payload);
  },
  balances(params: { employeeId?: string; year?: number } = {}) {
    const search = new URLSearchParams();
    if (params.employeeId) search.set('employeeId', params.employeeId);
    if (params.year) search.set('year', String(params.year));
    const qs = search.toString();
    return http.get<{ items: HrLeaveBalanceItem[] }>(
      `/plugins/plugin_hr/leaves/balances${qs ? `?${qs}` : ''}`,
    );
  },
  ledger(params: { balanceId?: string; employeeId?: string; limit?: number } = {}) {
    const search = new URLSearchParams();
    if (params.balanceId) search.set('balanceId', params.balanceId);
    if (params.employeeId) search.set('employeeId', params.employeeId);
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return http.get<{ items: HrLeaveLedgerItem[] }>(
      `/plugins/plugin_hr/leaves/ledger${qs ? `?${qs}` : ''}`,
    );
  },
  publishPlan(id: string) {
    return http.post<{
      planId: string;
      status: string;
      period: string;
      scopeDeptId: string;
      createdCount: number;
      evaluations: Array<{ id: string; employeeId: string; evaluatorId: string; deptId: string }>;
    }>(`/plugins/plugin_hr/performance/plans/${id}/publish`);
  },
  getEvaluation(id: string) {
    return http.get<HrRecordView>(`/plugins/plugin_hr/performance/evaluations/${id}`);
  },
  selfReview(id: string, payload: { selfScore: number; selfComment?: string }) {
    return http.post<HrRecordView>(`/plugins/plugin_hr/performance/evaluations/${id}/self-review`, payload);
  },
  managerReview(id: string, payload: { managerScore: number; managerComment?: string }) {
    return http.post<HrRecordView>(
      `/plugins/plugin_hr/performance/evaluations/${id}/manager-review`,
      payload,
    );
  },
  appeal(id: string, payload: { reason: string }) {
    return http.post<HrRecordView>(`/plugins/plugin_hr/performance/evaluations/${id}/appeal`, payload);
  },
  resolveAppeal(id: string, payload: { resolution: string; finalScore?: number }) {
    return http.post<HrRecordView>(
      `/plugins/plugin_hr/performance/evaluations/${id}/resolve-appeal`,
      payload,
    );
  },
  archive(id: string) {
    return http.post<HrRecordView>(`/plugins/plugin_hr/performance/evaluations/${id}/archive`);
  },
  distribution(params: { planId?: string; deptId?: string } = {}) {
    const search = new URLSearchParams();
    if (params.planId) search.set('planId', params.planId);
    if (params.deptId) search.set('deptId', params.deptId);
    const qs = search.toString();
    return http.get<HrDistributionResult>(
      `/plugins/plugin_hr/performance/distribution${qs ? `?${qs}` : ''}`,
    );
  },
  queryRecords(objectCode: string, body: { page?: number; pageSize?: number; q?: string } = {}) {
    return http.post<HrRecordQueryResult>(`/records/${objectCode}/query`, {
      page: body.page ?? 1,
      pageSize: body.pageSize ?? 100,
      ...(body.q ? { q: body.q } : {}),
    });
  },
  createRecord(objectCode: string, payload: { data: Record<string, unknown>; submit?: boolean }) {
    return http.post<HrRecordView>(`/records/${objectCode}`, {
      data: payload.data,
      submit: payload.submit ?? false,
    });
  },
};