import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarDays, Clock, MapPin, Plus, Wallet } from 'lucide-react';
import {
  Button,
  DataTable,
  FilterBar,
  FormDrawer,
  FormField,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusTag,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
  type StatusTone,
} from '@atlas/ui-web';
import { Card, CardContent } from '@/components/ui/card';
import {
  hrApi,
  type HrLeaveBalanceItem,
  type HrLeaveLedgerItem,
  type HrMonthlyItem,
} from '@/features/hr/api';
import { orgApi } from '@/features/org/api';
import { queryKeys } from '@/lib/query';

const PUNCH_RESULT_LABEL: Record<string, string> = {
  normal: '正常',
  late: '迟到',
  early: '早退',
  exception: '异常',
  field: '外勤',
};

const LEDGER_TYPE_MAP: Record<string, { label: string; tone: StatusTone }> = {
  grant: { label: '额度发放', tone: 'success' },
  deduct: { label: '请假扣减', tone: 'warning' },
  adjust: { label: '人工调整', tone: 'info' },
  revert: { label: '撤回退还', tone: 'info' },
  expire: { label: '到期清零', tone: 'neutral' },
};

const WEEKDAYS: Array<{ value: number; label: string }> = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 7, label: '周日' },
];

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function currentYear(): number {
  return new Date().getFullYear();
}

export default function HrPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'monthly' | 'balances'>('monthly');

  /* 筛选态 */
  const [month, setMonth] = useState(currentMonth());
  const [monthlyFilters, setMonthlyFilters] = useState<FilterValues>({ keyword: '', deptId: '' });
  const [balanceFilters, setBalanceFilters] = useState<FilterValues>({
    employeeId: '',
    leaveTypeId: '',
    year: String(currentYear()),
  });

  /* 弹窗与抽屉开关 */
  const [punchModalOpen, setPunchModalOpen] = useState(false);
  const [showAdvancedPunch, setShowAdvancedPunch] = useState(false);
  const [scheduleDrawerOpen, setScheduleDrawerOpen] = useState(false);
  const [grantDrawerOpen, setGrantDrawerOpen] = useState(false);
  const [activeBalance, setActiveBalance] = useState<HrLeaveBalanceItem | null>(null);

  /* 打卡表单 */
  const [punchForm, setPunchForm] = useState({
    groupId: '',
    workDate: '',
    punchType: 'clock_in' as 'clock_in' | 'clock_out',
    latitude: '',
    longitude: '',
    wifiSsid: '',
  });

  /* 批量排班表单 */
  const [scheduleForm, setScheduleForm] = useState({
    employeeId: '',
    attendanceGroupId: '',
    shiftId: '',
    startDate: '',
    endDate: '',
    weekdays: [1, 2, 3, 4, 5],
    cycleCode: '',
  });

  /* 假期发放表单 */
  const [grantForm, setGrantForm] = useState({
    employeeId: '',
    leaveTypeId: '',
    year: String(currentYear()),
    days: '5',
    reason: '年度带薪假期发放',
  });

  /* 数据查询 */
  const peopleQuery = useQuery({
    queryKey: queryKeys.org.people({ status: 'active' }),
    queryFn: () => orgApi.people(),
  });
  const unitsQuery = useQuery({ queryKey: queryKeys.org.units, queryFn: orgApi.units });
  const groupsQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_attendance_group'),
    queryFn: () => hrApi.queryRecords('hr_attendance_group'),
    retry: false,
  });
  const shiftsQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_shift'),
    queryFn: () => hrApi.queryRecords('hr_shift'),
    retry: false,
  });
  const leaveTypesQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_leave_type'),
    queryFn: () => hrApi.queryRecords('hr_leave_type'),
    retry: false,
  });
  const monthlyQuery = useQuery({
    queryKey: queryKeys.hr.monthly({ month }),
    queryFn: () => hrApi.monthly({ month }),
    retry: false,
    enabled: /^\d{4}-\d{2}$/.test(month),
  });
  const balanceQuery = useQuery({
    queryKey: queryKeys.hr.balances({
      employeeId: balanceFilters.employeeId || undefined,
      year: balanceFilters.year ? Number(balanceFilters.year) : undefined,
    }),
    queryFn: () =>
      hrApi.balances({
        ...(balanceFilters.employeeId ? { employeeId: balanceFilters.employeeId } : {}),
        ...(balanceFilters.year ? { year: Number(balanceFilters.year) } : {}),
      }),
    retry: false,
  });
  const ledgerQuery = useQuery({
    queryKey: queryKeys.hr.ledger({ balanceId: activeBalance?.id }),
    queryFn: () => hrApi.ledger({ balanceId: activeBalance?.id, limit: 50 }),
    retry: false,
    enabled: Boolean(activeBalance?.id),
  });

  const groups = groupsQuery.data?.items ?? [];
  const shifts = shiftsQuery.data?.items ?? [];
  const leaveTypes = useMemo(() => leaveTypesQuery.data?.items ?? [], [leaveTypesQuery.data?.items]);
  const people = useMemo(() => peopleQuery.data ?? [], [peopleQuery.data]);
  const totals = monthlyQuery.data?.totals;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.hr.all });
  };

  /* 变更动作 */
  const punchMutation = useMutation({
    mutationFn: () =>
      hrApi.punch({
        ...(punchForm.groupId ? { groupId: punchForm.groupId } : {}),
        ...(punchForm.workDate ? { workDate: punchForm.workDate } : {}),
        punchType: punchForm.punchType,
        ...(punchForm.latitude.trim() ? { latitude: Number(punchForm.latitude) } : {}),
        ...(punchForm.longitude.trim() ? { longitude: Number(punchForm.longitude) } : {}),
        ...(punchForm.wifiSsid.trim() ? { wifiSsid: punchForm.wifiSsid.trim() } : {}),
      }),
    onSuccess: (result) => {
      const label = PUNCH_RESULT_LABEL[result.result] ?? result.result;
      toast.success(`打卡成功：${label}${result.isField ? '（外勤）' : ''}`);
      setPunchModalOpen(false);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const scheduleMutation = useMutation({
    mutationFn: () =>
      hrApi.batchSchedules({
        employeeId: scheduleForm.employeeId,
        attendanceGroupId: scheduleForm.attendanceGroupId,
        shiftId: scheduleForm.shiftId,
        startDate: scheduleForm.startDate,
        endDate: scheduleForm.endDate,
        weekdays: scheduleForm.weekdays,
        ...(scheduleForm.cycleCode.trim() ? { cycleCode: scheduleForm.cycleCode.trim() } : {}),
      }),
    onSuccess: (result) => {
      toast.success(`排班已生成 ${result.created} 条，跳过重复 ${result.skipped} 条`);
      setScheduleDrawerOpen(false);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const grantMutation = useMutation({
    mutationFn: () =>
      hrApi.grantLeave({
        employeeId: grantForm.employeeId,
        leaveTypeId: grantForm.leaveTypeId,
        year: Number(grantForm.year) || currentYear(),
        days: Number(grantForm.days),
        ...(grantForm.reason.trim() ? { reason: grantForm.reason.trim() } : {}),
      }),
    onSuccess: (result) => {
      toast.success(`发放成功：${result.balance.leaveTypeName} 当前剩余 ${result.balance.remainingDays} 天`);
      setGrantDrawerOpen(false);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const locateCurrentPosition = () => {
    if (!navigator.geolocation) {
      toast.error('当前浏览器不支持地理定位');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPunchForm((prev) => ({
          ...prev,
          latitude: pos.coords.latitude.toFixed(6),
          longitude: pos.coords.longitude.toFixed(6),
        }));
        toast.success('已获取当前位置坐标');
      },
      () => toast.error('定位获取失败，请检查浏览器定位权限'),
    );
  };

  const toggleWeekday = (day: number) => {
    setScheduleForm((prev) => ({
      ...prev,
      weekdays: prev.weekdays.includes(day)
        ? prev.weekdays.filter((d) => d !== day)
        : [...prev.weekdays, day].sort((a, b) => a - b),
    }));
  };

  /* 过滤数据 */
  const filteredMonthly = useMemo(() => {
    const kw = (monthlyFilters.keyword ?? '').trim().toLowerCase();
    return (monthlyQuery.data?.items ?? []).filter((item) => {
      if (monthlyFilters.deptId && item.deptId !== monthlyFilters.deptId) return false;
      if (kw && !item.employeeName.toLowerCase().includes(kw) && !(item.deptName ?? '').toLowerCase().includes(kw)) {
        return false;
      }
      return true;
    });
  }, [monthlyQuery.data, monthlyFilters]);

  const filteredBalances = useMemo(() => {
    return (balanceQuery.data?.items ?? []).filter((item) => {
      if (balanceFilters.leaveTypeId && item.leaveTypeId !== balanceFilters.leaveTypeId) return false;
      return true;
    });
  }, [balanceQuery.data, balanceFilters.leaveTypeId]);

  /* 筛选栏字段 */
  const monthlyFilterFields: FilterField[] = useMemo(
    () => [
      { key: 'keyword', label: '员工搜索', placeholder: '搜索员工姓名或部门…' },
      {
        key: 'deptId',
        label: '部门',
        type: 'select',
        options: (unitsQuery.data ?? []).map((u) => ({ value: u.id, label: u.name })),
      },
    ],
    [unitsQuery.data],
  );

  const balanceFilterFields: FilterField[] = useMemo(
    () => [
      {
        key: 'employeeId',
        label: '员工',
        type: 'select',
        options: people.map((p) => ({ value: p.id, label: `${p.name}（${p.employeeNo}）` })),
      },
      {
        key: 'leaveTypeId',
        label: '假期类型',
        type: 'select',
        options: leaveTypes.map((lt) => ({ value: lt.id, label: lt.title })),
      },
      {
        key: 'year',
        label: '年度',
        type: 'select',
        options: [currentYear() - 1, currentYear(), currentYear() + 1].map((y) => ({
          value: String(y),
          label: `${y} 年`,
        })),
      },
    ],
    [people, leaveTypes],
  );

  /* 列定义 */
  const monthlyColumns: Array<DataTableColumn<HrMonthlyItem>> = [
    { id: 'employee', header: '员工', cell: ({ row }) => <span className="font-medium text-ink">{row.original.employeeName}</span> },
    { id: 'dept', header: '部门', cell: ({ row }) => <span className="text-ink-2">{row.original.deptName ?? '—'}</span> },
    { id: 'planned', header: '应出勤(天)', cell: ({ row }) => <span className="num text-ink-2">{row.original.plannedDays}</span> },
    { id: 'attended', header: '实出勤(天)', cell: ({ row }) => <span className="num font-medium text-ink">{row.original.attendedDays}</span> },
    {
      id: 'late',
      header: '迟到',
      cell: ({ row }) => (
        <span className={`num ${row.original.lateCount > 0 ? 'font-medium text-warning' : 'text-ink-3'}`}>
          {row.original.lateCount}
        </span>
      ),
    },
    {
      id: 'early',
      header: '早退',
      cell: ({ row }) => (
        <span className={`num ${row.original.earlyCount > 0 ? 'font-medium text-warning' : 'text-ink-3'}`}>
          {row.original.earlyCount}
        </span>
      ),
    },
    {
      id: 'exception',
      header: '异常',
      cell: ({ row }) => (
        <span className={`num ${row.original.exceptionCount > 0 ? 'font-medium text-danger' : 'text-ink-3'}`}>
          {row.original.exceptionCount}
        </span>
      ),
    },
    { id: 'field', header: '外勤', cell: ({ row }) => <span className="num text-ink-2">{row.original.fieldCount}</span> },
    { id: 'leave', header: '请假(天)', cell: ({ row }) => <span className="num text-ink-2">{row.original.leaveDays}</span> },
    { id: 'overtime', header: '加班(h)', cell: ({ row }) => <span className="num text-ink-2">{row.original.overtimeHours}</span> },
  ];

  const balanceColumns: Array<DataTableColumn<HrLeaveBalanceItem>> = [
    { id: 'employee', header: '员工', cell: ({ row }) => <span className="font-medium text-ink">{row.original.employeeName}</span> },
    { id: 'type', header: '假期类型', cell: ({ row }) => <StatusTag tone="info" label={row.original.leaveTypeName} /> },
    { id: 'year', header: '年度', cell: ({ row }) => <span className="num text-ink-2">{row.original.year}</span> },
    { id: 'total', header: '总额(天)', cell: ({ row }) => <span className="num text-ink-2">{row.original.totalDays}</span> },
    { id: 'used', header: '已用(天)', cell: ({ row }) => <span className="num text-ink-2">{row.original.usedDays}</span> },
    {
      id: 'remaining',
      header: '剩余可用(天)',
      cell: ({ row }) => <span className="num font-semibold text-primary">{row.original.remainingDays}</span>,
    },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <Button
          size="sm"
          variant="ghost"
          onClick={(e) => {
            e.stopPropagation();
            setActiveBalance(row.original);
          }}
        >
          查看流水
        </Button>
      ),
    },
  ];

  const ledgerColumns: Array<DataTableColumn<HrLeaveLedgerItem>> = [
    { id: 'time', header: '时间', cell: ({ row }) => <span className="num text-xs text-ink-3">{formatTime(row.original.createdAt)}</span> },
    {
      id: 'type',
      header: '类型',
      cell: ({ row }) => {
        const meta = LEDGER_TYPE_MAP[row.original.entryType] ?? {
          label: row.original.entryType,
          tone: 'neutral' as StatusTone,
        };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'change',
      header: '变动(天)',
      cell: ({ row }) => (
        <span className={`num font-medium ${row.original.changeDays >= 0 ? 'text-success' : 'text-warning'}`}>
          {row.original.changeDays > 0 ? `+${row.original.changeDays}` : row.original.changeDays}
        </span>
      ),
    },
    { id: 'after', header: '结余(天)', cell: ({ row }) => <span className="num font-medium text-ink">{row.original.balanceAfter}</span> },
    { id: 'reason', header: '说明', cell: ({ row }) => <span className="text-ink-2">{row.original.reason}</span> },
    { id: 'actor', header: '操作人', cell: ({ row }) => <span className="text-ink-3">{row.original.actorName ?? '系统'}</span> },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="考勤与假期"
        description="统一查看月度出勤统计与假期余额，支持快捷打卡、按周批量排班与假期发放追溯。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => setScheduleDrawerOpen(true)}>
              <CalendarDays className="h-4 w-4" /> 批量排班
            </Button>
            <Button variant="outline" onClick={() => setGrantDrawerOpen(true)}>
              <Wallet className="h-4 w-4" /> 发放假期
            </Button>
            <Button onClick={() => setPunchModalOpen(true)}>
              <Clock className="h-4 w-4" /> 快捷打卡
            </Button>
          </div>
        }
      />

      {/* 4 张业务 KPI 摘要卡 */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="py-4">
            <p className="text-xs text-ink-3">本月应出勤 / 实出勤（人天）</p>
            <p className="num mt-1.5 text-2xl font-bold text-ink">
              {totals?.attendedDays ?? 0}
              <span className="ml-1 text-sm font-normal text-ink-3">/ {totals?.plannedDays ?? 0}</span>
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-xs text-ink-3">迟到 / 早退 / 异常（次）</p>
            <p className="num mt-1.5 text-2xl font-bold text-warning">
              {(totals?.lateCount ?? 0) + (totals?.earlyCount ?? 0) + (totals?.exceptionCount ?? 0)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-xs text-ink-3">外勤打卡（次）</p>
            <p className="num mt-1.5 text-2xl font-bold text-primary">{totals?.fieldCount ?? 0}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-xs text-ink-3">请假（天）/ 加班（小时）</p>
            <p className="num mt-1.5 text-2xl font-bold text-ink">
              {totals?.leaveDays ?? 0}
              <span className="ml-1.5 text-sm font-normal text-ink-3">天 · {totals?.overtimeHours ?? 0}h</span>
            </p>
          </CardContent>
        </Card>
      </div>

      {/* 二级分段页签 */}
      <div className="inline-flex rounded-control border border-line bg-muted/60 p-1">
        <button
          type="button"
          onClick={() => setActiveTab('monthly')}
          className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
            activeTab === 'monthly' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
          }`}
        >
          月度考勤统计
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('balances')}
          className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
            activeTab === 'balances' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
          }`}
        >
          假期余额台账
        </button>
      </div>

      {activeTab === 'monthly' ? (
        <div className="space-y-4">
          <FilterBar
            fields={monthlyFilterFields}
            value={monthlyFilters}
            onChange={setMonthlyFilters}
            onReset={() => setMonthlyFilters({ keyword: '', deptId: '' })}
            extra={
              <label className="flex items-center gap-2 text-[13px] font-medium text-ink-2">
                <span>统计月份</span>
                <Input
                  type="month"
                  className="w-40"
                  value={month}
                  onChange={(e) => setMonth(e.target.value || currentMonth())}
                />
              </label>
            }
          />

          <DataTable
            columns={monthlyColumns}
            data={filteredMonthly}
            rowKey={(row) => row.id}
            loading={monthlyQuery.isLoading}
            error={monthlyQuery.error ? (monthlyQuery.error as Error).message : null}
            emptyTitle="当前月份暂无考勤统计"
            emptyDescription="请切换统计月份，或先完成排班与打卡记录。"
            footer={
              totals ? (
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-ink-2">
                  <span className="font-medium text-ink">本月合计（{filteredMonthly.length} 人）</span>
                  <div className="num flex flex-wrap items-center gap-4">
                    <span>应出勤 {totals.plannedDays} 天</span>
                    <span>实出勤 {totals.attendedDays} 天</span>
                    <span>迟到 {totals.lateCount}</span>
                    <span>早退 {totals.earlyCount}</span>
                    <span>异常 {totals.exceptionCount}</span>
                    <span>外勤 {totals.fieldCount}</span>
                    <span>请假 {totals.leaveDays} 天</span>
                    <span>加班 {totals.overtimeHours} h</span>
                  </div>
                </div>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="space-y-4">
          <FilterBar
            fields={balanceFilterFields}
            value={balanceFilters}
            onChange={setBalanceFilters}
            onReset={() =>
              setBalanceFilters({ employeeId: '', leaveTypeId: '', year: String(currentYear()) })
            }
          />

          <DataTable
            columns={balanceColumns}
            data={filteredBalances}
            rowKey={(row) => row.id}
            loading={balanceQuery.isLoading}
            onRowClick={(row) => setActiveBalance(row)}
            emptyTitle="暂无假期余额账户"
            emptyDescription="点击右上角「发放假期」为员工发放年度假期额度。"
          />
        </div>
      )}

      {/* 居中弹窗：快捷打卡 */}
      <Modal
        open={punchModalOpen}
        title="快捷打卡"
        description="默认按当前排班自动匹配考勤组，围栏外打卡将自动标记外勤。"
        onClose={() => setPunchModalOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setPunchModalOpen(false)}>
              取消
            </Button>
            <Button disabled={punchMutation.isPending} onClick={() => punchMutation.mutate()}>
              {punchMutation.isPending ? '打卡中…' : '立即打卡'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            {(
              [
                { value: 'clock_in', label: '上班打卡', desc: '记录当日开始工作时间' },
                { value: 'clock_out', label: '下班打卡', desc: '记录当日结束工作时间' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setPunchForm({ ...punchForm, punchType: opt.value })}
                className={`rounded-xl border p-3.5 text-left transition ${
                  punchForm.punchType === opt.value
                    ? 'border-primary bg-primary/8 text-ink'
                    : 'border-line bg-surface text-ink-2 hover:bg-muted/60'
                }`}
              >
                <p className="text-sm font-semibold">{opt.label}</p>
                <p className="mt-0.5 text-xs text-ink-3">{opt.desc}</p>
              </button>
            ))}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="考勤组">
              <Select
                value={punchForm.groupId}
                onChange={(e) => setPunchForm({ ...punchForm, groupId: e.target.value })}
              >
                <option value="">按排班自动匹配</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="归属日期" hint="留空默认今天">
              <Input
                type="date"
                value={punchForm.workDate}
                onChange={(e) => setPunchForm({ ...punchForm, workDate: e.target.value })}
              />
            </FormField>
          </div>

          <div className="rounded-xl border border-line bg-muted/45 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowAdvancedPunch((v) => !v)}
                className="text-[13px] font-medium text-ink-2 hover:text-ink"
              >
                {showAdvancedPunch ? '收起定位与 WiFi 信息' : '展开定位与 WiFi 信息（可选）'}
              </button>
              <Button size="sm" variant="ghost" onClick={locateCurrentPosition}>
                <MapPin className="h-3.5 w-3.5" /> 获取当前定位
              </Button>
            </div>
            {showAdvancedPunch && (
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <FormField label="WiFi 名称">
                  <Input
                    placeholder="如：Atlas-Office"
                    value={punchForm.wifiSsid}
                    onChange={(e) => setPunchForm({ ...punchForm, wifiSsid: e.target.value })}
                  />
                </FormField>
                <FormField label="纬度">
                  <Input
                    className="num"
                    placeholder="22.5431"
                    value={punchForm.latitude}
                    onChange={(e) => setPunchForm({ ...punchForm, latitude: e.target.value })}
                  />
                </FormField>
                <FormField label="经度">
                  <Input
                    className="num"
                    placeholder="114.0579"
                    value={punchForm.longitude}
                    onChange={(e) => setPunchForm({ ...punchForm, longitude: e.target.value })}
                  />
                </FormField>
              </div>
            )}
          </div>
        </div>
      </Modal>

      {/* 右侧抽屉：批量排班 */}
      <FormDrawer
        open={scheduleDrawerOpen}
        title="批量生成排班"
        description="按日期范围与工作日星期批量排班，已存在日期自动跳过。"
        width="lg"
        onClose={() => setScheduleDrawerOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setScheduleDrawerOpen(false)}>
              取消
            </Button>
            <Button
              disabled={
                scheduleMutation.isPending ||
                !scheduleForm.employeeId ||
                !scheduleForm.attendanceGroupId ||
                !scheduleForm.shiftId ||
                !scheduleForm.startDate ||
                !scheduleForm.endDate ||
                scheduleForm.weekdays.length === 0
              }
              onClick={() => scheduleMutation.mutate()}
            >
              {scheduleMutation.isPending ? '生成中…' : '确认生成排班'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="排班员工" required>
            <Select
              value={scheduleForm.employeeId}
              onChange={(e) => setScheduleForm({ ...scheduleForm, employeeId: e.target.value })}
            >
              <option value="">请选择员工</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}（{person.employeeNo} · {person.orgUnitName}）
                </option>
              ))}
            </Select>
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="考勤组" required>
              <Select
                value={scheduleForm.attendanceGroupId}
                onChange={(e) => setScheduleForm({ ...scheduleForm, attendanceGroupId: e.target.value })}
              >
                <option value="">请选择考勤组</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="班次" required>
              <Select
                value={scheduleForm.shiftId}
                onChange={(e) => setScheduleForm({ ...scheduleForm, shiftId: e.target.value })}
              >
                <option value="">请选择班次</option>
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="开始日期" required>
              <Input
                type="date"
                value={scheduleForm.startDate}
                onChange={(e) => setScheduleForm({ ...scheduleForm, startDate: e.target.value })}
              />
            </FormField>
            <FormField label="结束日期" required>
              <Input
                type="date"
                value={scheduleForm.endDate}
                onChange={(e) => setScheduleForm({ ...scheduleForm, endDate: e.target.value })}
              />
            </FormField>
          </div>
          <FormField label="生效星期" required hint="点击切换排班覆盖的工作日">
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((item) => {
                const checked = scheduleForm.weekdays.includes(item.value);
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => toggleWeekday(item.value)}
                    className={`rounded-control border px-3.5 py-1.5 text-[13px] font-medium transition ${
                      checked
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-line bg-surface text-ink-2 hover:bg-muted'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </FormField>
          <FormField label="排班周期备注" hint="可选，便于区分轮班批次">
            <Input
              placeholder="例如：2026-12-A组"
              value={scheduleForm.cycleCode}
              onChange={(e) => setScheduleForm({ ...scheduleForm, cycleCode: e.target.value })}
            />
          </FormField>
        </div>
      </FormDrawer>

      {/* 右侧抽屉：发放假期 */}
      <FormDrawer
        open={grantDrawerOpen}
        title="发放假期额度"
        description="发放后立即更新员工可用余额并记录不可篡改明细流水。"
        width="md"
        onClose={() => setGrantDrawerOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setGrantDrawerOpen(false)}>
              取消
            </Button>
            <Button
              disabled={
                grantMutation.isPending ||
                !grantForm.employeeId ||
                !grantForm.leaveTypeId ||
                !Number(grantForm.days)
              }
              onClick={() => grantMutation.mutate()}
            >
              <Plus className="h-4 w-4" /> {grantMutation.isPending ? '发放中…' : '确认发放'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="员工" required>
            <Select
              value={grantForm.employeeId}
              onChange={(e) => setGrantForm({ ...grantForm, employeeId: e.target.value })}
            >
              <option value="">请选择员工</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}（{person.employeeNo} · {person.orgUnitName}）
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="假期类型" required>
            <Select
              value={grantForm.leaveTypeId}
              onChange={(e) => setGrantForm({ ...grantForm, leaveTypeId: e.target.value })}
            >
              <option value="">请选择假期类型</option>
              {leaveTypes.map((lt) => (
                <option key={lt.id} value={lt.id}>
                  {lt.title}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="归属年度" required>
              <Input
                type="number"
                className="num"
                value={grantForm.year}
                onChange={(e) => setGrantForm({ ...grantForm, year: e.target.value })}
              />
            </FormField>
            <FormField label="发放天数" required>
              <Input
                type="number"
                step="0.5"
                className="num"
                value={grantForm.days}
                onChange={(e) => setGrantForm({ ...grantForm, days: e.target.value })}
              />
            </FormField>
          </div>
          <FormField label="发放原因">
            <Input
              placeholder="例如：年度带薪年假发放"
              value={grantForm.reason}
              onChange={(e) => setGrantForm({ ...grantForm, reason: e.target.value })}
            />
          </FormField>
        </div>
      </FormDrawer>

      {/* 右侧抽屉：员工假期流水 */}
      <FormDrawer
        open={Boolean(activeBalance)}
        title={
          activeBalance
            ? `${activeBalance.employeeName} · ${activeBalance.leaveTypeName}（${activeBalance.year} 年）`
            : '假期变动流水'
        }
        description={
          activeBalance
            ? `总额 ${activeBalance.totalDays} 天 · 已用 ${activeBalance.usedDays} 天 · 当前剩余 ${activeBalance.remainingDays} 天`
            : undefined
        }
        width="lg"
        onClose={() => setActiveBalance(null)}
      >
        <DataTable
          columns={ledgerColumns}
          data={ledgerQuery.data?.items ?? []}
          rowKey={(row) => row.id}
          loading={ledgerQuery.isLoading}
          emptyTitle="暂无假期变动流水"
          emptyDescription="发放或请假审批扣减后会自动生成对应明细。"
        />
      </FormDrawer>
    </div>
  );
}
