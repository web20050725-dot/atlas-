import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Award, BarChart3, Send } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  DataTable,
  EChart,
  FilterBar,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  Select,
  StatusTag,
  Textarea,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
  type StatusTone,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { hrApi, type HrRecordView } from '@/features/hr/api';
import { getDesignTokens } from '@/design/tokens';
import { queryKeys } from '@/lib/query';
import { useUiStore } from '@/stores/ui';

function text(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

const PLAN_STATUS_MAP: Record<string, { label: string; tone: StatusTone }> = {
  draft: { label: '草稿', tone: 'neutral' },
  published: { label: '已发布', tone: 'success' },
  closed: { label: '已结束', tone: 'info' },
};

const EVAL_STATUS_MAP: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: '待自评', tone: 'neutral' },
  self_submitted: { label: '待主管终评', tone: 'info' },
  manager_reviewed: { label: '已终评', tone: 'warning' },
  appealed: { label: '申诉中', tone: 'danger' },
  archived: { label: '已归档', tone: 'success' },
};

const GRADE_TONE: Record<string, StatusTone> = {
  A: 'success',
  B: 'info',
  C: 'warning',
  D: 'danger',
};

type EvalActionState = {
  record: HrRecordView;
  type: 'self' | 'manager' | 'appeal' | 'resolve';
};

export default function HrPerformancePage() {
  const queryClient = useQueryClient();
  const theme = useUiStore((s) => s.theme);
  const tokens = useMemo(() => getDesignTokens(theme), [theme]);

  /* 筛选态 */
  const [planPeriod, setPlanPeriod] = useState('');
  const [distPlanId, setDistPlanId] = useState('');
  const [evalFilters, setEvalFilters] = useState<FilterValues>({ keyword: '', status: '' });

  /* 抽屉与确认弹窗态 */
  const [publishConfirmPlan, setPublishConfirmPlan] = useState<HrRecordView | null>(null);
  const [archiveConfirmEval, setArchiveConfirmEval] = useState<HrRecordView | null>(null);
  const [evalAction, setEvalAction] = useState<EvalActionState | null>(null);
  const [evalForm, setEvalForm] = useState({
    score: '85',
    comment: '',
    reason: '',
    resolution: '',
    finalScore: '',
  });

  const plansQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_perf_plan'),
    queryFn: () => hrApi.queryRecords('hr_perf_plan'),
    retry: false,
  });
  const evaluationsQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_perf_evaluation'),
    queryFn: () => hrApi.queryRecords('hr_perf_evaluation'),
    retry: false,
  });
  const metricsQuery = useQuery({
    queryKey: queryKeys.hr.records('hr_perf_metric'),
    queryFn: () => hrApi.queryRecords('hr_perf_metric'),
    retry: false,
  });
  const distributionQuery = useQuery({
    queryKey: queryKeys.hr.distribution({ planId: distPlanId || undefined }),
    queryFn: () => hrApi.distribution(distPlanId ? { planId: distPlanId } : {}),
    retry: false,
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.hr.all });
  };

  const publishMutation = useMutation({
    mutationFn: (id: string) => hrApi.publishPlan(id),
    onSuccess: (result) => {
      toast.success(`考核计划已发布，共生成 ${result.createdCount} 张考核单`);
      setPublishConfirmPlan(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const evalMutation = useMutation({
    mutationFn: async () => {
      if (!evalAction) throw new Error('请选择操作');
      const id = evalAction.record.id;
      const score = Number(evalForm.score);
      if (evalAction.type === 'self') {
        return hrApi.selfReview(id, {
          selfScore: score,
          ...(evalForm.comment.trim() ? { selfComment: evalForm.comment.trim() } : {}),
        });
      }
      if (evalAction.type === 'manager') {
        return hrApi.managerReview(id, {
          managerScore: score,
          ...(evalForm.comment.trim() ? { managerComment: evalForm.comment.trim() } : {}),
        });
      }
      if (evalAction.type === 'appeal') {
        return hrApi.appeal(id, { reason: evalForm.reason.trim() });
      }
      return hrApi.resolveAppeal(id, {
        resolution: evalForm.resolution.trim(),
        ...(evalForm.finalScore.trim() ? { finalScore: Number(evalForm.finalScore) } : {}),
      });
    },
    onSuccess: () => {
      toast.success('考核单状态已更新');
      setEvalAction(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const archiveMutation = useMutation({
    mutationFn: (id: string) => hrApi.archive(id),
    onSuccess: () => {
      toast.success('考核单已归档');
      setArchiveConfirmEval(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const plans = useMemo(() => {
    const items = plansQuery.data?.items ?? [];
    if (!planPeriod) return items;
    return items.filter((p) => text(p.data, 'period').startsWith(planPeriod));
  }, [plansQuery.data, planPeriod]);

  const metrics = metricsQuery.data?.items ?? [];
  const distribution = distributionQuery.data;

  const filteredEvaluations = useMemo(() => {
    const kw = (evalFilters.keyword ?? '').trim().toLowerCase();
    return (evaluationsQuery.data?.items ?? []).filter((item) => {
      const status = text(item.data, 'status');
      if (evalFilters.status && status !== evalFilters.status) return false;
      if (kw && !item.title.toLowerCase().includes(kw) && !text(item.data, 'period').toLowerCase().includes(kw)) {
        return false;
      }
      return true;
    });
  }, [evaluationsQuery.data, evalFilters]);

  const openEvalDrawer = (record: HrRecordView, type: EvalActionState['type']) => {
    const existingScore =
      type === 'manager'
        ? text(record.data, 'manager_score') || text(record.data, 'self_score') || '85'
        : text(record.data, 'self_score') || '85';
    setEvalForm({
      score: existingScore,
      comment: '',
      reason: '',
      resolution: '',
      finalScore: text(record.data, 'manager_score') || '',
    });
    setEvalAction({ record, type });
  };

  /* 绩效等级分布 EChart 配置 */
  const distributionChartOption = useMemo(() => {
    const grades = ['A', 'B', 'C', 'D'];
    const labels = ['A 优秀', 'B 良好', 'C 合格', 'D 待改进'];
    const values = grades.map((g) => distribution?.grades[g] ?? 0);
    return {
      tooltip: { trigger: 'axis' as const, axisPointer: { type: 'shadow' as const } },
      grid: { left: 32, right: 16, top: 18, bottom: 26 },
      xAxis: {
        type: 'category' as const,
        data: labels,
        axisLine: { lineStyle: { color: tokens.color.line } },
        axisLabel: { color: tokens.color.ink2, fontSize: 12 },
      },
      yAxis: {
        type: 'value' as const,
        minInterval: 1,
        splitLine: { lineStyle: { color: tokens.color.line, type: 'dashed' as const } },
        axisLabel: { color: tokens.color.ink3, fontSize: 12 },
      },
      series: [
        {
          name: '人数',
          type: 'bar' as const,
          barMaxWidth: 36,
          itemStyle: { color: tokens.color.primary, borderRadius: [6, 6, 0, 0] },
          data: values,
        },
      ],
    };
  }, [distribution, tokens]);

  const evalFilterFields: FilterField[] = [
    { key: 'keyword', label: '搜索考核单', placeholder: '搜索员工姓名或周期…' },
    {
      key: 'status',
      label: '考核状态',
      type: 'select',
      options: Object.entries(EVAL_STATUS_MAP).map(([value, meta]) => ({ value, label: meta.label })),
    },
  ];

  const planColumns: Array<DataTableColumn<HrRecordView>> = [
    { id: 'title', header: '考核计划', cell: ({ row }) => <span className="font-medium text-ink">{row.original.title}</span> },
    { id: 'period', header: '周期', cell: ({ row }) => <span className="num text-xs text-ink-2">{text(row.original.data, 'period') || '—'}</span> },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => {
        const raw = text(row.original.data, 'status') || row.original.status;
        const meta = PLAN_STATUS_MAP[raw] ?? { label: raw, tone: 'neutral' as StatusTone };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => {
        const isPublished = (text(row.original.data, 'status') || row.original.status) === 'published';
        return (
          <Button
            size="sm"
            variant={isPublished ? 'ghost' : 'primary'}
            disabled={publishMutation.isPending || isPublished}
            onClick={() => setPublishConfirmPlan(row.original)}
          >
            {isPublished ? '已发布' : '发布计划'}
          </Button>
        );
      },
    },
  ];

  const evalColumns: Array<DataTableColumn<HrRecordView>> = [
    { id: 'title', header: '考核单', cell: ({ row }) => <span className="font-medium text-ink">{row.original.title}</span> },
    { id: 'period', header: '周期', cell: ({ row }) => <span className="num text-xs text-ink-2">{text(row.original.data, 'period') || '—'}</span> },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => {
        const raw = text(row.original.data, 'status');
        const meta = EVAL_STATUS_MAP[raw] ?? { label: raw || '—', tone: 'neutral' as StatusTone };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    { id: 'selfScore', header: '自评分', cell: ({ row }) => <span className="num text-ink-2">{text(row.original.data, 'self_score') || '—'}</span> },
    { id: 'managerScore', header: '终评分', cell: ({ row }) => <span className="num font-medium text-ink">{text(row.original.data, 'manager_score') || '—'}</span> },
    {
      id: 'grade',
      header: '最终等级',
      cell: ({ row }) => {
        const grade = text(row.original.data, 'final_grade');
        return grade ? <StatusTag tone={GRADE_TONE[grade] ?? 'neutral'} label={grade} /> : <span className="text-ink-3">—</span>;
      },
    },
    { id: 'salary', header: '基本工资', cell: ({ row }) => <span className="num text-ink-2">{text(row.original.data, 'base_salary') || '—'}</span> },
    { id: 'bonus', header: '绩效奖金', cell: ({ row }) => <span className="num text-ink-2">{text(row.original.data, 'bonus_amount') || '—'}</span> },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => {
        const status = text(row.original.data, 'status');
        return (
          <div className="flex flex-wrap items-center gap-1">
            {status === 'pending' && (
              <Button size="sm" variant="outline" onClick={() => openEvalDrawer(row.original, 'self')}>
                自评
              </Button>
            )}
            {status === 'self_submitted' && (
              <Button size="sm" variant="outline" onClick={() => openEvalDrawer(row.original, 'manager')}>
                主管终评
              </Button>
            )}
            {status === 'manager_reviewed' && (
              <>
                <Button size="sm" onClick={() => setArchiveConfirmEval(row.original)}>
                  归档
                </Button>
                <Button size="sm" variant="outline" onClick={() => openEvalDrawer(row.original, 'appeal')}>
                  申诉
                </Button>
              </>
            )}
            {status === 'appealed' && (
              <Button size="sm" variant="outline" onClick={() => openEvalDrawer(row.original, 'resolve')}>
                处理申诉
              </Button>
            )}
            {status === 'archived' && <span className="text-xs text-ink-3">已完成</span>}
          </div>
        );
      },
    },
  ];

  const evalDrawerTitle =
    evalAction?.type === 'self'
      ? '提交员工自评'
      : evalAction?.type === 'manager'
        ? '提交主管终评'
        : evalAction?.type === 'appeal'
          ? '发起绩效申诉'
          : '处理绩效申诉';

  return (
    <div className="space-y-5">
      <PageHeader
        title="绩效考核"
        description="管理绩效考核计划、部门等级分布以及「自评 → 主管终评 → 申诉/归档」全流程。"
      />

      {/* 上区：考核计划 + 部门绩效分布 */}
      <div className="grid gap-5 xl:grid-cols-[1.1fr_1fr]">
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Award className="h-4 w-4 text-primary" /> 考核计划
                </CardTitle>
                <CardDescription>
                  当前已配置 <span className="num font-medium text-ink">{metrics.length}</span> 项考核指标，发布后自动下发至覆盖部门。
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  type="month"
                  aria-label="按月份筛选计划"
                  className="w-36"
                  value={planPeriod}
                  onChange={(e) => setPlanPeriod(e.target.value)}
                />
                {planPeriod && (
                  <Button size="sm" variant="ghost" onClick={() => setPlanPeriod('')}>
                    全部
                  </Button>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <DataTable
              columns={planColumns}
              data={plans}
              rowKey={(row) => row.id}
              loading={plansQuery.isLoading}
              emptyTitle="暂无匹配的考核计划"
              emptyDescription="清空月份筛选查看全部历史或待发布计划。"
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-primary" /> 部门绩效分布
                </CardTitle>
                <CardDescription>统计已归档考核单的平均分与等级分布。</CardDescription>
              </div>
              <Select
                aria-label="选择统计考核计划"
                className="w-48"
                value={distPlanId}
                onChange={(e) => setDistPlanId(e.target.value)}
              >
                <option value="">全部考核计划</option>
                {(plansQuery.data?.items ?? []).map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.title}
                  </option>
                ))}
              </Select>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {distribution && (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <div className="rounded-xl border border-line bg-muted/45 p-3">
                    <p className="text-xs text-ink-3">归档考核单</p>
                    <p className="num mt-1 text-lg font-semibold text-ink">{distribution.total}</p>
                  </div>
                  <div className="rounded-xl border border-line bg-muted/45 p-3">
                    <p className="text-xs text-ink-3">平均得分</p>
                    <p className="num mt-1 text-lg font-semibold text-primary">{distribution.averageScore}</p>
                  </div>
                  <div className="rounded-xl border border-line bg-muted/45 p-3">
                    <p className="text-xs text-ink-3">覆盖部门</p>
                    <p className="num mt-1 text-lg font-semibold text-ink">{distribution.departments.length}</p>
                  </div>
                </div>
                <EChart option={distributionChartOption} height={190} />
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 下区：员工考核单台账 */}
      <div className="space-y-3">
        <FilterBar
          fields={evalFilterFields}
          value={evalFilters}
          onChange={setEvalFilters}
          onReset={() => setEvalFilters({ keyword: '', status: '' })}
          extra={<span className="text-xs text-ink-3">薪资与奖金按字段权限自动脱敏</span>}
        />

        <DataTable
          columns={evalColumns}
          data={filteredEvaluations}
          rowKey={(row) => row.id}
          loading={evaluationsQuery.isLoading}
          emptyTitle="暂无员工考核单"
          emptyDescription="考核计划发布后将自动生成对应部门的员工考核单。"
        />
      </div>

      {/* 右侧抽屉：考核评定与申诉处理 */}
      <FormDrawer
        open={Boolean(evalAction)}
        title={evalDrawerTitle}
        description={evalAction?.record.title}
        width="md"
        onClose={() => setEvalAction(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setEvalAction(null)}>
              取消
            </Button>
            <Button disabled={evalMutation.isPending} onClick={() => evalMutation.mutate()}>
              <Send className="h-3.5 w-3.5" /> {evalMutation.isPending ? '提交中…' : '确认提交'}
            </Button>
          </>
        }
      >
        {evalAction && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3 rounded-xl border border-line bg-muted/45 p-3.5 text-center">
              <div>
                <p className="text-xs text-ink-3">考核周期</p>
                <p className="num mt-1 text-sm font-medium text-ink">{text(evalAction.record.data, 'period') || '—'}</p>
              </div>
              <div>
                <p className="text-xs text-ink-3">当前自评</p>
                <p className="num mt-1 text-sm font-medium text-ink">{text(evalAction.record.data, 'self_score') || '—'}</p>
              </div>
              <div>
                <p className="text-xs text-ink-3">当前终评</p>
                <p className="num mt-1 text-sm font-medium text-ink">{text(evalAction.record.data, 'manager_score') || '—'}</p>
              </div>
            </div>

            {metrics.length > 0 && (
              <div className="space-y-2 rounded-xl border border-line bg-surface p-3.5">
                <p className="text-[13px] font-semibold text-ink">考核指标参考</p>
                <ul className="space-y-1 text-xs text-ink-2">
                  {metrics.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-2">
                      <span>{m.title}</span>
                      <span className="num text-ink-3">{text(m.data, 'target')}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {(evalAction.type === 'self' || evalAction.type === 'manager') && (
              <>
                <FormField label={evalAction.type === 'self' ? '自评得分（0 ~ 100）' : '主管终评得分（0 ~ 100）'} required>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    className="num"
                    value={evalForm.score}
                    onChange={(e) => setEvalForm({ ...evalForm, score: e.target.value })}
                  />
                </FormField>
                <FormField label="评语说明">
                  <Textarea
                    rows={4}
                    placeholder="总结本周期核心成果、改进项或辅导建议（可选）"
                    value={evalForm.comment}
                    onChange={(e) => setEvalForm({ ...evalForm, comment: e.target.value })}
                  />
                </FormField>
              </>
            )}

            {evalAction.type === 'appeal' && (
              <FormField label="申诉理由" required>
                <Textarea
                  rows={4}
                  placeholder="请客观说明对终评结果的异议依据及相关佐证"
                  value={evalForm.reason}
                  onChange={(e) => setEvalForm({ ...evalForm, reason: e.target.value })}
                />
              </FormField>
            )}

            {evalAction.type === 'resolve' && (
              <>
                <FormField label="申诉复核结论" required>
                  <Textarea
                    rows={4}
                    placeholder="填写复核处理结果与沟通说明"
                    value={evalForm.resolution}
                    onChange={(e) => setEvalForm({ ...evalForm, resolution: e.target.value })}
                  />
                </FormField>
                <FormField label="调整后最终得分（0 ~ 100）" hint="留空表示维持原终评得分">
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    className="num"
                    value={evalForm.finalScore}
                    onChange={(e) => setEvalForm({ ...evalForm, finalScore: e.target.value })}
                  />
                </FormField>
              </>
            )}
          </div>
        )}
      </FormDrawer>

      {/* 发布计划高危二次确认 */}
      <ConfirmDialog
        open={Boolean(publishConfirmPlan)}
        title="确认发布考核计划"
        description={
          publishConfirmPlan
            ? `发布「${publishConfirmPlan.title}」后，系统将为适用范围内全部员工自动生成考核单并开启自评流程，确认继续？`
            : ''
        }
        confirmLabel="确认发布"
        loading={publishMutation.isPending}
        onClose={() => setPublishConfirmPlan(null)}
        onConfirm={() => {
          if (publishConfirmPlan) publishMutation.mutate(publishConfirmPlan.id);
        }}
      />

      {/* 考核单归档二次确认 */}
      <ConfirmDialog
        open={Boolean(archiveConfirmEval)}
        title="确认归档考核单"
        description={
          archiveConfirmEval
            ? `归档「${archiveConfirmEval.title}」后结果将锁定并计入部门绩效分布统计，无法再次修改。`
            : ''
        }
        confirmLabel="确认归档"
        loading={archiveMutation.isPending}
        onClose={() => setArchiveConfirmEval(null)}
        onConfirm={() => {
          if (archiveConfirmEval) archiveMutation.mutate(archiveConfirmEval.id);
        }}
      />
    </div>
  );
}
