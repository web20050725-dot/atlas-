import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Award, CalendarDays, RefreshCw, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { hrApi, type HrRecordView } from '@/features/hr/api';
import { queryKeys } from '@/lib/query';

const inputClass =
  'w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-slate-400';

function text(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

const GRADE_LABEL: Record<string, string> = { A: 'A（优秀）', B: 'B（良好）', C: 'C（合格）', D: 'D（待改进）' };
const EVAL_STATUS_LABEL: Record<string, string> = {
  pending: '待自评',
  self_submitted: '待主管终评',
  manager_reviewed: '已终评',
  appealed: '申诉中',
  archived: '已归档',
};
const PUNCH_RESULT_LABEL: Record<string, string> = {
  normal: '正常',
  late: '迟到',
  early: '早退',
  exception: '异常',
  field: '外勤',
};

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function currentYear(): number {
  return new Date().getFullYear();
}

export default function HrPage({ initialTab = 'attendance' }: { initialTab?: 'attendance' | 'performance' }) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'attendance' | 'performance'>(initialTab);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.hr.all });
    void queryClient.invalidateQueries({ queryKey: queryKeys.config.all });
  };

  const summaryQuery = useQuery({ queryKey: queryKeys.hr.summary, queryFn: hrApi.summary, retry: false });
  const groupsQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_attendance_group'),
    queryFn: () => hrApi.queryRecords('hr_attendance_group'),
    retry: false,
    enabled: tab === 'attendance',
  });
  const shiftsQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_shift'),
    queryFn: () => hrApi.queryRecords('hr_shift'),
    retry: false,
    enabled: tab === 'attendance',
  });
  const leaveTypesQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_leave_type'),
    queryFn: () => hrApi.queryRecords('hr_leave_type'),
    retry: false,
    enabled: tab === 'attendance',
  });
  const plansQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_perf_plan'),
    queryFn: () => hrApi.queryRecords('hr_perf_plan'),
    retry: false,
    enabled: tab === 'performance',
  });
  const evaluationsQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_perf_evaluation'),
    queryFn: () => hrApi.queryRecords('hr_perf_evaluation'),
    retry: false,
    enabled: tab === 'performance',
  });
  const metricsQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_perf_metric'),
    queryFn: () => hrApi.queryRecords('hr_perf_metric'),
    retry: false,
    enabled: tab === 'performance',
  });

  const groups = groupsQuery.data?.items ?? [];
  const shifts = shiftsQuery.data?.items ?? [];
  const leaveTypes = leaveTypesQuery.data?.items ?? [];
  const plans = plansQuery.data?.items ?? [];
  const evaluations = evaluationsQuery.data?.items ?? [];
  const metrics = metricsQuery.data?.items ?? [];

  /* ------------------------------------------------ 考勤打卡 */
  const [punchForm, setPunchForm] = useState({
    groupId: '',
    workDate: '',
    punchType: 'clock_in' as 'clock_in' | 'clock_out',
    latitude: '',
    longitude: '',
    wifiSsid: '',
  });
  const punchMutation = useMutation({
    mutationFn: () =>
      hrApi.punch({
        ...(punchForm.groupId.trim() ? { groupId: punchForm.groupId.trim() } : {}),
        ...(punchForm.workDate ? { workDate: punchForm.workDate } : {}),
        punchType: punchForm.punchType,
        ...(punchForm.latitude.trim() ? { latitude: Number(punchForm.latitude) } : {}),
        ...(punchForm.longitude.trim() ? { longitude: Number(punchForm.longitude) } : {}),
        ...(punchForm.wifiSsid.trim() ? { wifiSsid: punchForm.wifiSsid.trim() } : {}),
      }),
    onSuccess: (result) => {
      const label = PUNCH_RESULT_LABEL[result.result] ?? result.result;
      toast.success(`打卡成功：${label}${result.isField ? '（外勤）' : ''}`);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  /* ------------------------------------------------ 排班批量 */
  const [scheduleForm, setScheduleForm] = useState({
    employeeId: '',
    attendanceGroupId: '',
    shiftId: '',
    startDate: '',
    endDate: '',
    weekdays: '1,2,3,4,5',
    cycleCode: '',
  });
  const scheduleMutation = useMutation({
    mutationFn: () =>
      hrApi.batchSchedules({
        employeeId: scheduleForm.employeeId.trim(),
        attendanceGroupId: scheduleForm.attendanceGroupId.trim(),
        shiftId: scheduleForm.shiftId.trim(),
        startDate: scheduleForm.startDate,
        endDate: scheduleForm.endDate,
        weekdays: scheduleForm.weekdays
          .split(',')
          .map((item) => Number(item.trim()))
          .filter((item) => Number.isInteger(item) && item >= 1 && item <= 7),
        ...(scheduleForm.cycleCode.trim() ? { cycleCode: scheduleForm.cycleCode.trim() } : {}),
      }),
    onSuccess: (result) => {
      toast.success(`排班已生成 ${result.created} 条，跳过重复 ${result.skipped} 条`);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  /* ------------------------------------------------ 月度考勤 */
  const [month, setMonth] = useState(currentMonth());
  const monthlyQuery = useQuery({
    queryKey: queryKeys.hr.monthly({ month }),
    queryFn: () => hrApi.monthly({ month }),
    retry: false,
    enabled: tab === 'attendance' && /^\d{4}-\d{2}$/.test(month),
  });

  /* ------------------------------------------------ 假期余额与流水 */
  const [balanceEmployeeId, setBalanceEmployeeId] = useState('');
  const balanceQuery = useQuery({
    queryKey: queryKeys.hr.balances({ employeeId: balanceEmployeeId.trim() || undefined }),
    queryFn: () =>
      hrApi.balances(balanceEmployeeId.trim() ? { employeeId: balanceEmployeeId.trim() } : {}),
    retry: false,
    enabled: tab === 'attendance',
  });
  const [grantForm, setGrantForm] = useState({
    employeeId: '',
    leaveTypeId: '',
    year: String(currentYear()),
    days: '5',
    reason: '年度年假发放',
  });
  const grantMutation = useMutation({
    mutationFn: () =>
      hrApi.grantLeave({
        employeeId: grantForm.employeeId.trim(),
        leaveTypeId: grantForm.leaveTypeId.trim(),
        year: Number(grantForm.year) || currentYear(),
        days: Number(grantForm.days),
        ...(grantForm.reason.trim() ? { reason: grantForm.reason.trim() } : {}),
      }),
    onSuccess: (result) => {
      toast.success(`发放成功：${result.balance.leaveTypeName} 剩余 ${result.balance.remainingDays} 天`);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const [ledgerBalanceId, setLedgerBalanceId] = useState('');
  const ledgerQuery = useQuery({
    queryKey: queryKeys.hr.ledger({ balanceId: ledgerBalanceId.trim() || undefined }),
    queryFn: () =>
      hrApi.ledger(ledgerBalanceId.trim() ? { balanceId: ledgerBalanceId.trim() } : { limit: 50 }),
    retry: false,
    enabled: tab === 'attendance',
  });

  /* ------------------------------------------------ 绩效计划与考核单 */
  const [planPeriod, setPlanPeriod] = useState(currentMonth());
  const publishMutation = useMutation({
    mutationFn: (id: string) => hrApi.publishPlan(id),
    onSuccess: (result) => {
      toast.success(`考核计划已发布，生成 ${result.createdCount} 张考核单`);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const [evalAction, setEvalAction] = useState<{ id: string; type: 'self' | 'manager' | 'appeal' | 'resolve' } | null>(null);
  const [evalForm, setEvalForm] = useState({
    score: '85',
    comment: '',
    reason: '',
    resolution: '',
    finalScore: '',
  });
  const evalMutation = useMutation({
    mutationFn: async () => {
      if (!evalAction) throw new Error('请选择操作');
      const score = Number(evalForm.score);
      if (evalAction.type === 'self') {
        return hrApi.selfReview(evalAction.id, {
          selfScore: score,
          ...(evalForm.comment.trim() ? { selfComment: evalForm.comment.trim() } : {}),
        });
      }
      if (evalAction.type === 'manager') {
        return hrApi.managerReview(evalAction.id, {
          managerScore: score,
          ...(evalForm.comment.trim() ? { managerComment: evalForm.comment.trim() } : {}),
        });
      }
      if (evalAction.type === 'appeal') {
        return hrApi.appeal(evalAction.id, { reason: evalForm.reason.trim() });
      }
      return hrApi.resolveAppeal(evalAction.id, {
        resolution: evalForm.resolution.trim(),
        ...(evalForm.finalScore.trim() ? { finalScore: Number(evalForm.finalScore) } : {}),
      });
    },
    onSuccess: () => {
      toast.success('考核单已更新');
      setEvalAction(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const archiveMutation = useMutation({
    mutationFn: (id: string) => hrApi.archive(id),
    onSuccess: () => {
      toast.success('考核单已归档');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const [distPlanId, setDistPlanId] = useState('');
  const distributionQuery = useQuery({
    queryKey: queryKeys.hr.distribution({ planId: distPlanId || undefined }),
    queryFn: () => hrApi.distribution(distPlanId ? { planId: distPlanId } : {}),
    retry: false,
    enabled: tab === 'performance',
  });

  const monthlyItems = monthlyQuery.data?.items ?? [];
  const balanceItems = balanceQuery.data?.items ?? [];
  const ledgerItems = ledgerQuery.data?.items ?? [];
  const totals = monthlyQuery.data?.totals;
  const distribution = distributionQuery.data;

  const counts = useMemo(() => summaryQuery.data?.counts ?? {}, [summaryQuery.data]);
  const enabled = summaryQuery.data?.enabled ?? false;

  return (
    <div className="space-y-5 p-4 md:p-6">
      <PageHeader
        title="HR 考勤绩效"
        description="考勤排班、定位/WiFi 打卡、假期余额只追加账本、月度考勤统计与绩效考核闭环。"
        actions={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant={tab === 'attendance' ? 'primary' : 'outline'}
              onClick={() => setTab('attendance')}
            >
              考勤与假期
            </Button>
            <Button
              size="sm"
              variant={tab === 'performance' ? 'primary' : 'outline'}
              onClick={() => setTab('performance')}
            >
              绩效考核
            </Button>
            <Button size="sm" variant="outline" onClick={refresh}>
              <RefreshCw className="mr-1 h-4 w-4" />
              刷新
            </Button>
          </div>
        }
      />

      <Card>
        <CardContent className="flex flex-wrap items-center gap-4 p-4 text-sm text-slate-600">
          <span>
            插件状态：<strong className={enabled ? 'text-emerald-600' : 'text-amber-600'}>{enabled ? '已启用' : '未安装或未启用'}</strong>
          </span>
          <span>月度考勤记录：{counts.hr_monthly_attendance ?? 0}</span>
          <span>假期余额账户：{counts.hr_leave_balance ?? 0}</span>
          <span>假期流水：{summaryQuery.data?.ledgerEntries ?? 0} 条（只追加）</span>
          <span>考核单：{counts.hr_perf_evaluation ?? 0}</span>
          <span>围栏默认半径：{summaryQuery.data?.settings.defaultGeofenceRadiusM ?? '—'} 米</span>
        </CardContent>
      </Card>

      {tab === 'attendance' ? (
        <div className="space-y-5">
          <div className="grid gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarDays className="h-4 w-4" /> 定位 / WiFi 打卡
                </CardTitle>
                <CardDescription>围栏外可标记外勤或拒绝；异常自动进入月度统计。</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 md:grid-cols-2">
                <select
                  className={inputClass}
                  value={punchForm.groupId}
                  onChange={(event) => setPunchForm({ ...punchForm, groupId: event.target.value })}
                >
                  <option value="">按排班自动匹配考勤组</option>
                  {groups.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
                <select
                  className={inputClass}
                  value={punchForm.punchType}
                  onChange={(event) =>
                    setPunchForm({ ...punchForm, punchType: event.target.value as 'clock_in' | 'clock_out' })
                  }
                >
                  <option value="clock_in">上班打卡</option>
                  <option value="clock_out">下班打卡</option>
                </select>
                <input
                  type="date"
                  className={inputClass}
                  value={punchForm.workDate}
                  onChange={(event) => setPunchForm({ ...punchForm, workDate: event.target.value })}
                />
                <input
                  className={inputClass}
                  placeholder="WiFi SSID（可选）"
                  value={punchForm.wifiSsid}
                  onChange={(event) => setPunchForm({ ...punchForm, wifiSsid: event.target.value })}
                />
                <input
                  className={inputClass}
                  placeholder="纬度，例如 22.5431"
                  value={punchForm.latitude}
                  onChange={(event) => setPunchForm({ ...punchForm, latitude: event.target.value })}
                />
                <input
                  className={inputClass}
                  placeholder="经度，例如 114.0579"
                  value={punchForm.longitude}
                  onChange={(event) => setPunchForm({ ...punchForm, longitude: event.target.value })}
                />
                <div className="md:col-span-2">
                  <Button
                    className="w-full"
                    disabled={punchMutation.isPending}
                    onClick={() => punchMutation.mutate()}
                  >
                    立即打卡
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">排班批量生成</CardTitle>
                <CardDescription>按日期区间与星期生成排班，重复日期自动跳过。</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 md:grid-cols-2">
                <input
                  className={inputClass}
                  placeholder="员工用户 ID"
                  value={scheduleForm.employeeId}
                  onChange={(event) => setScheduleForm({ ...scheduleForm, employeeId: event.target.value })}
                />
                <select
                  className={inputClass}
                  value={scheduleForm.attendanceGroupId}
                  onChange={(event) => setScheduleForm({ ...scheduleForm, attendanceGroupId: event.target.value })}
                >
                  <option value="">选择考勤组</option>
                  {groups.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
                <select
                  className={inputClass}
                  value={scheduleForm.shiftId}
                  onChange={(event) => setScheduleForm({ ...scheduleForm, shiftId: event.target.value })}
                >
                  <option value="">选择班次</option>
                  {shifts.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
                <input
                  className={inputClass}
                  placeholder="周期编码（可选）"
                  value={scheduleForm.cycleCode}
                  onChange={(event) => setScheduleForm({ ...scheduleForm, cycleCode: event.target.value })}
                />
                <input
                  type="date"
                  className={inputClass}
                  value={scheduleForm.startDate}
                  onChange={(event) => setScheduleForm({ ...scheduleForm, startDate: event.target.value })}
                />
                <input
                  type="date"
                  className={inputClass}
                  value={scheduleForm.endDate}
                  onChange={(event) => setScheduleForm({ ...scheduleForm, endDate: event.target.value })}
                />
                <input
                  className={inputClass}
                  placeholder="星期（1-7，逗号分隔）"
                  value={scheduleForm.weekdays}
                  onChange={(event) => setScheduleForm({ ...scheduleForm, weekdays: event.target.value })}
                />
                <div className="md:col-span-2">
                  <Button
                    className="w-full"
                    variant="outline"
                    disabled={
                      scheduleMutation.isPending ||
                      !scheduleForm.employeeId.trim() ||
                      !scheduleForm.attendanceGroupId ||
                      !scheduleForm.shiftId ||
                      !scheduleForm.startDate ||
                      !scheduleForm.endDate
                    }
                    onClick={() => scheduleMutation.mutate()}
                  >
                    生成排班
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-base">月度考勤统计看板</CardTitle>
                <CardDescription>排班应出勤、出勤、迟到/早退、异常、外勤、请假与加班汇总。</CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="month"
                  className={inputClass}
                  value={month}
                  onChange={(event) => setMonth(event.target.value || currentMonth())}
                />
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {monthlyQuery.error ? (
                <p className="text-sm text-amber-600">{(monthlyQuery.error as Error).message}</p>
              ) : (
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b text-xs text-slate-500">
                      <th className="py-2 pr-3">员工</th>
                      <th className="py-2 pr-3">部门</th>
                      <th className="py-2 pr-3">应出勤</th>
                      <th className="py-2 pr-3">出勤</th>
                      <th className="py-2 pr-3">迟到</th>
                      <th className="py-2 pr-3">早退</th>
                      <th className="py-2 pr-3">异常</th>
                      <th className="py-2 pr-3">外勤</th>
                      <th className="py-2 pr-3">请假</th>
                      <th className="py-2 pr-3">加班(h)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyItems.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="py-6 text-center text-slate-400">
                          当前月份暂无考勤统计
                        </td>
                      </tr>
                    ) : (
                      monthlyItems.map((item) => (
                        <tr key={item.id} className="border-b last:border-0">
                          <td className="py-2 pr-3">{item.employeeName}</td>
                          <td className="py-2 pr-3">{item.deptName ?? '—'}</td>
                          <td className="py-2 pr-3">{item.plannedDays}</td>
                          <td className="py-2 pr-3">{item.attendedDays}</td>
                          <td className="py-2 pr-3">{item.lateCount}</td>
                          <td className="py-2 pr-3">{item.earlyCount}</td>
                          <td className="py-2 pr-3">{item.exceptionCount}</td>
                          <td className="py-2 pr-3">{item.fieldCount}</td>
                          <td className="py-2 pr-3">{item.leaveDays}</td>
                          <td className="py-2 pr-3">{item.overtimeHours}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  {totals ? (
                    <tfoot>
                      <tr className="border-t bg-slate-50 font-medium">
                        <td className="py-2 pr-3" colSpan={2}>
                          合计
                        </td>
                        <td className="py-2 pr-3">{totals.plannedDays}</td>
                        <td className="py-2 pr-3">{totals.attendedDays}</td>
                        <td className="py-2 pr-3">{totals.lateCount}</td>
                        <td className="py-2 pr-3">{totals.earlyCount}</td>
                        <td className="py-2 pr-3">{totals.exceptionCount}</td>
                        <td className="py-2 pr-3">{totals.fieldCount}</td>
                        <td className="py-2 pr-3">{totals.leaveDays}</td>
                        <td className="py-2 pr-3">{totals.overtimeHours}</td>
                      </tr>
                    </tfoot>
                  ) : null}
                </table>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Wallet className="h-4 w-4" /> 假期余额发放
                </CardTitle>
                <CardDescription>发放会追加一条只追加账本流水，余额与流水同步更新。</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 md:grid-cols-2">
                <input
                  className={inputClass}
                  placeholder="员工用户 ID"
                  value={grantForm.employeeId}
                  onChange={(event) => setGrantForm({ ...grantForm, employeeId: event.target.value })}
                />
                <select
                  className={inputClass}
                  value={grantForm.leaveTypeId}
                  onChange={(event) => setGrantForm({ ...grantForm, leaveTypeId: event.target.value })}
                >
                  <option value="">选择假期类型</option>
                  {leaveTypes.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
                <input
                  className={inputClass}
                  placeholder="年度"
                  value={grantForm.year}
                  onChange={(event) => setGrantForm({ ...grantForm, year: event.target.value })}
                />
                <input
                  className={inputClass}
                  placeholder="发放天数"
                  value={grantForm.days}
                  onChange={(event) => setGrantForm({ ...grantForm, days: event.target.value })}
                />
                <input
                  className={inputClass + ' md:col-span-2'}
                  placeholder="发放原因"
                  value={grantForm.reason}
                  onChange={(event) => setGrantForm({ ...grantForm, reason: event.target.value })}
                />
                <div className="md:col-span-2">
                  <Button
                    className="w-full"
                    disabled={
                      grantMutation.isPending ||
                      !grantForm.employeeId.trim() ||
                      !grantForm.leaveTypeId ||
                      !Number(grantForm.days)
                    }
                    onClick={() => grantMutation.mutate()}
                  >
                    发放假期余额
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">假期余额台账</CardTitle>
                <CardDescription>受数据范围控制，普通员工仅见本人余额。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex gap-2">
                  <input
                    className={inputClass}
                    placeholder="按员工用户 ID 筛选"
                    value={balanceEmployeeId}
                    onChange={(event) => setBalanceEmployeeId(event.target.value)}
                  />
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b text-xs text-slate-500">
                        <th className="py-2 pr-3">员工</th>
                        <th className="py-2 pr-3">假期类型</th>
                        <th className="py-2 pr-3">年度</th>
                        <th className="py-2 pr-3">总额</th>
                        <th className="py-2 pr-3">已用</th>
                        <th className="py-2 pr-3">剩余</th>
                        <th className="py-2 pr-3">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {balanceItems.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-5 text-center text-slate-400">
                            暂无假期余额
                          </td>
                        </tr>
                      ) : (
                        balanceItems.map((item) => (
                          <tr key={item.id} className="border-b last:border-0">
                            <td className="py-2 pr-3">{item.employeeName}</td>
                            <td className="py-2 pr-3">{item.leaveTypeName}</td>
                            <td className="py-2 pr-3">{item.year}</td>
                            <td className="py-2 pr-3">{item.totalDays}</td>
                            <td className="py-2 pr-3">{item.usedDays}</td>
                            <td className="py-2 pr-3 font-medium">{item.remainingDays}</td>
                            <td className="py-2 pr-3">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setLedgerBalanceId(item.id)}
                              >
                                查看流水
                              </Button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-base">假期流水账本（只追加）</CardTitle>
                <CardDescription>
                  {ledgerBalanceId ? `当前筛选余额账户：${ledgerBalanceId}` : '最近 50 条假期发放/扣减流水'}
                </CardDescription>
              </div>
              {ledgerBalanceId ? (
                <Button size="sm" variant="outline" onClick={() => setLedgerBalanceId('')}>
                  清除筛选
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-slate-500">
                    <th className="py-2 pr-3">时间</th>
                    <th className="py-2 pr-3">员工</th>
                    <th className="py-2 pr-3">类型</th>
                    <th className="py-2 pr-3">变动天数</th>
                    <th className="py-2 pr-3">变动后余额</th>
                    <th className="py-2 pr-3">原因</th>
                    <th className="py-2 pr-3">操作人</th>
                  </tr>
                </thead>
                <tbody>
                  {ledgerItems.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-5 text-center text-slate-400">
                        暂无假期流水
                      </td>
                    </tr>
                  ) : (
                    ledgerItems.map((item) => (
                      <tr key={item.id} className="border-b last:border-0">
                        <td className="py-2 pr-3">{formatTime(item.createdAt)}</td>
                        <td className="py-2 pr-3">{item.employeeName}</td>
                        <td className="py-2 pr-3">{item.entryType}</td>
                        <td className="py-2 pr-3">{item.changeDays}</td>
                        <td className="py-2 pr-3">{item.balanceAfter}</td>
                        <td className="py-2 pr-3">{item.reason}</td>
                        <td className="py-2 pr-3">{item.actorName ?? '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="grid gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Award className="h-4 w-4" /> 绩效考核计划
                </CardTitle>
                <CardDescription>
                  绩效指标 {metrics.length} 个；发布计划会为适用范围部门及下级部门员工生成考核单。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex gap-2">
                  <input
                    type="month"
                    className={inputClass}
                    value={planPeriod}
                    onChange={(event) => setPlanPeriod(event.target.value || currentMonth())}
                  />
                </div>
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b text-xs text-slate-500">
                      <th className="py-2 pr-3">计划</th>
                      <th className="py-2 pr-3">周期</th>
                      <th className="py-2 pr-3">状态</th>
                      <th className="py-2 pr-3">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plans.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-5 text-center text-slate-400">
                          暂无考核计划，可在通用记录页创建
                        </td>
                      </tr>
                    ) : (
                      plans.map((plan) => (
                        <tr key={plan.id} className="border-b last:border-0">
                          <td className="py-2 pr-3">{plan.title}</td>
                          <td className="py-2 pr-3">{text(plan.data, 'period')}</td>
                          <td className="py-2 pr-3">{text(plan.data, 'status')}</td>
                          <td className="py-2 pr-3">
                            <Button
                              size="sm"
                              disabled={publishMutation.isPending || text(plan.data, 'status') === 'published'}
                              onClick={() => publishMutation.mutate(plan.id)}
                            >
                              {text(plan.data, 'status') === 'published' ? '已发布' : '发布计划'}
                            </Button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">部门绩效分布统计</CardTitle>
                <CardDescription>仅统计已归档考核单；主管/人事可见，受数据范围约束。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <select
                  className={inputClass}
                  value={distPlanId}
                  onChange={(event) => setDistPlanId(event.target.value)}
                >
                  <option value="">全部考核计划</option>
                  {plans.map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.title}
                    </option>
                  ))}
                </select>
                {distributionQuery.error ? (
                  <p className="text-sm text-amber-600">{(distributionQuery.error as Error).message}</p>
                ) : distribution ? (
                  <>
                    <div className="grid grid-cols-3 gap-2 text-sm">
                      <div className="rounded-md bg-slate-50 p-3">
                        <div className="text-xs text-slate-500">归档考核单</div>
                        <div className="text-lg font-semibold">{distribution.total}</div>
                      </div>
                      <div className="rounded-md bg-slate-50 p-3">
                        <div className="text-xs text-slate-500">平均分</div>
                        <div className="text-lg font-semibold">{distribution.averageScore}</div>
                      </div>
                      <div className="rounded-md bg-slate-50 p-3">
                        <div className="text-xs text-slate-500">等级分布</div>
                        <div className="text-sm font-medium">
                          {['A', 'B', 'C', 'D'].map((g) => `${g}:${distribution.grades[g] ?? 0}`).join(' / ')}
                        </div>
                      </div>
                    </div>
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b text-xs text-slate-500">
                          <th className="py-2 pr-3">部门</th>
                          <th className="py-2 pr-3">人数</th>
                          <th className="py-2 pr-3">平均分</th>
                          <th className="py-2 pr-3">等级分布</th>
                        </tr>
                      </thead>
                      <tbody>
                        {distribution.departments.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-4 text-center text-slate-400">
                              暂无已归档考核单
                            </td>
                          </tr>
                        ) : (
                          distribution.departments.map((dept) => (
                            <tr key={dept.deptId} className="border-b last:border-0">
                              <td className="py-2 pr-3">{dept.deptName}</td>
                              <td className="py-2 pr-3">{dept.total}</td>
                              <td className="py-2 pr-3">{dept.averageScore}</td>
                              <td className="py-2 pr-3">
                                {['A', 'B', 'C', 'D']
                                  .map((g) => `${GRADE_LABEL[g]?.split('（')[0] ?? g}:${dept.grades[g] ?? 0}`)
                                  .join(' / ')}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </>
                ) : (
                  <p className="text-sm text-slate-400">加载中…</p>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">员工考核单（自评 → 主管终评 → 申诉/归档）</CardTitle>
              <CardDescription>
                仅本人与考评人可见考核单；敏感薪资字段对普通员工与主管按字段权限脱敏展示。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 overflow-x-auto">
              {evalAction ? (
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <div className="mb-2 text-sm font-medium">
                    {evalAction.type === 'self' && '提交员工自评'}
                    {evalAction.type === 'manager' && '提交主管终评'}
                    {evalAction.type === 'appeal' && '发起绩效申诉'}
                    {evalAction.type === 'resolve' && '处理绩效申诉'}
                  </div>
                  <div className="grid gap-2 md:grid-cols-3">
                    {(evalAction.type === 'self' || evalAction.type === 'manager') && (
                      <input
                        className={inputClass}
                        placeholder="评分（0-100）"
                        value={evalForm.score}
                        onChange={(event) => setEvalForm({ ...evalForm, score: event.target.value })}
                      />
                    )}
                    {(evalAction.type === 'self' || evalAction.type === 'manager') && (
                      <input
                        className={inputClass}
                        placeholder="评语（可选）"
                        value={evalForm.comment}
                        onChange={(event) => setEvalForm({ ...evalForm, comment: event.target.value })}
                      />
                    )}
                    {evalAction.type === 'appeal' && (
                      <input
                        className={inputClass + ' md:col-span-2'}
                        placeholder="申诉理由"
                        value={evalForm.reason}
                        onChange={(event) => setEvalForm({ ...evalForm, reason: event.target.value })}
                      />
                    )}
                    {evalAction.type === 'resolve' && (
                      <>
                        <input
                          className={inputClass}
                          placeholder="处理结果说明"
                          value={evalForm.resolution}
                          onChange={(event) => setEvalForm({ ...evalForm, resolution: event.target.value })}
                        />
                        <input
                          className={inputClass}
                          placeholder="调整后最终分数（可选）"
                          value={evalForm.finalScore}
                          onChange={(event) => setEvalForm({ ...evalForm, finalScore: event.target.value })}
                        />
                      </>
                    )}
                    <Button
                      size="sm"
                      disabled={evalMutation.isPending}
                      onClick={() => evalMutation.mutate()}
                    >
                      确认提交
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setEvalAction(null)}>
                      取消
                    </Button>
                  </div>
                </div>
              ) : null}
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-slate-500">
                    <th className="py-2 pr-3">考核单</th>
                    <th className="py-2 pr-3">周期</th>
                    <th className="py-2 pr-3">状态</th>
                    <th className="py-2 pr-3">自评</th>
                    <th className="py-2 pr-3">终评</th>
                    <th className="py-2 pr-3">最终等级</th>
                    <th className="py-2 pr-3">基本工资</th>
                    <th className="py-2 pr-3">奖金</th>
                    <th className="py-2 pr-3">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {evaluations.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-5 text-center text-slate-400">
                        暂无考核单
                      </td>
                    </tr>
                  ) : (
                    evaluations.map((item: HrRecordView) => {
                      const status = text(item.data, 'status');
                      return (
                        <tr key={item.id} className="border-b last:border-0">
                          <td className="py-2 pr-3">{item.title}</td>
                          <td className="py-2 pr-3">{text(item.data, 'period')}</td>
                          <td className="py-2 pr-3">{EVAL_STATUS_LABEL[status] ?? status}</td>
                          <td className="py-2 pr-3">{text(item.data, 'self_score') || '—'}</td>
                          <td className="py-2 pr-3">{text(item.data, 'manager_score') || '—'}</td>
                          <td className="py-2 pr-3">{text(item.data, 'final_grade') || '—'}</td>
                          <td className="py-2 pr-3">{text(item.data, 'base_salary') || '—'}</td>
                          <td className="py-2 pr-3">{text(item.data, 'bonus_amount') || '—'}</td>
                          <td className="py-2 pr-3">
                            <div className="flex flex-wrap gap-1">
                              {status === 'pending' ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setEvalAction({ id: item.id, type: 'self' })}
                                >
                                  自评
                                </Button>
                              ) : null}
                              {status === 'self_submitted' ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setEvalAction({ id: item.id, type: 'manager' })}
                                >
                                  主管终评
                                </Button>
                              ) : null}
                              {status === 'manager_reviewed' ? (
                                <>
                                  <Button
                                    size="sm"
                                    disabled={archiveMutation.isPending}
                                    onClick={() => archiveMutation.mutate(item.id)}
                                  >
                                    归档
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setEvalAction({ id: item.id, type: 'appeal' })}
                                  >
                                    申诉
                                  </Button>
                                </>
                              ) : null}
                              {status === 'appealed' ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setEvalAction({ id: item.id, type: 'resolve' })}
                                >
                                  处理申诉
                                </Button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}