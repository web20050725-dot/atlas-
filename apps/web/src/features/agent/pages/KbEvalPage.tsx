import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FlaskConical, ListChecks, Play, Plus, Save, SlidersHorizontal, Trash2 } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  DataTable,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  Select,
  StatusTag,
  Switch,
  Textarea,
  type DataTableColumn,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  agentApi,
  type KbEvalRunDetail,
  type KbEvalRunSummary,
  type KbRetrievalSettings,
} from '@/features/agent/api';
import { queryKeys } from '@/lib/query';

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function deltaText(current: number, previous: number | undefined, asPercent = true): string {
  if (previous === undefined) return '—';
  const diff = current - previous;
  const text = asPercent ? `${(diff * 100).toFixed(1)}pt` : `${Math.round(diff)}ms`;
  return `${diff >= 0 ? '+' : ''}${text}`;
}

const DEFAULT_SETTINGS: KbRetrievalSettings = {
  ocrPolicy: 'auto',
  screenshotScoreFactor: 0.5,
  queryRewriteEnabled: false,
  rerankEnabled: false,
  visionEnabled: false,
  ocrTimeoutMs: 8000,
};

const OCR_POLICY_LABEL: Record<KbRetrievalSettings['ocrPolicy'], string> = {
  auto: '防向量污染（推荐）',
  caption_only: '仅图片说明',
  full: 'OCR 全文入库',
};

export default function KbEvalPage() {
  const queryClient = useQueryClient();

  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [casesDrawerOpen, setCasesDrawerOpen] = useState(false);
  const [deleteConfirmCase, setDeleteConfirmCase] = useState<{ id: string; question: string } | null>(null);

  const settingsQuery = useQuery({
    queryKey: queryKeys.agent.retrievalSettings,
    queryFn: agentApi.retrievalSettings,
  });
  const casesQuery = useQuery({
    queryKey: queryKeys.agent.evalCases({ page: 1, pageSize: 50 }),
    queryFn: () => agentApi.evalCases({ page: 1, pageSize: 50 }),
  });
  const runsQuery = useQuery({
    queryKey: queryKeys.agent.evalRuns({ page: 1, pageSize: 20 }),
    queryFn: () => agentApi.evalRuns({ page: 1, pageSize: 20 }),
  });

  const [settings, setSettings] = useState<KbRetrievalSettings>(DEFAULT_SETTINGS);
  useEffect(() => {
    if (settingsQuery.data) setSettings(settingsQuery.data);
  }, [settingsQuery.data]);

  const saveSettings = useMutation({
    mutationFn: () => agentApi.updateRetrievalSettings(settings),
    onSuccess: (data) => {
      setSettings(data);
      setSettingsDrawerOpen(false);
      toast.success('检索增强配置已保存');
      void queryClient.invalidateQueries({ queryKey: queryKeys.agent.retrievalSettings });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const [question, setQuestion] = useState('');
  const [keywords, setKeywords] = useState('');
  const [docIds, setDocIds] = useState('');
  const [topK, setTopK] = useState(5);

  const createCase = useMutation({
    mutationFn: () =>
      agentApi.createEvalCase({
        question: question.trim(),
        expectedKeywords: keywords
          .split(/[,，\n]/)
          .map((item) => item.trim())
          .filter(Boolean),
        expectedDocIds: docIds
          .split(/[,，\n]/)
          .map((item) => item.trim())
          .filter(Boolean),
        topK,
      }),
    onSuccess: () => {
      toast.success('评测用例已添加');
      setQuestion('');
      setKeywords('');
      setDocIds('');
      setTopK(5);
      void queryClient.invalidateQueries({ queryKey: ['kb', 'eval', 'cases'] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const deleteCase = useMutation({
    mutationFn: (id: string) => agentApi.deleteEvalCase(id),
    onSuccess: () => {
      toast.success('评测用例已删除');
      setDeleteConfirmCase(null);
      void queryClient.invalidateQueries({ queryKey: ['kb', 'eval', 'cases'] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const [activeRun, setActiveRun] = useState<KbEvalRunDetail | null>(null);

  const runEval = useMutation({
    mutationFn: () => agentApi.runEval({}),
    onSuccess: (data) => {
      setActiveRun(data);
      toast.success(`评测完成：命中率 ${percent(data.hitRate)}`);
      void queryClient.invalidateQueries({ queryKey: ['kb', 'eval', 'runs'] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const openRun = useMutation({
    mutationFn: (id: string) => agentApi.evalRun(id),
    onSuccess: (data) => setActiveRun(data),
    onError: (error: Error) => toast.error(error.message),
  });

  const cases = casesQuery.data?.items ?? [];
  const runs = runsQuery.data?.items ?? [];

  const caseResultColumns: Array<DataTableColumn<KbEvalRunDetail['report']['cases'][number]>> = [
    {
      id: 'question',
      header: '评测问题',
      cell: ({ row }) => (
        <span className="block max-w-[280px] truncate font-medium text-ink" title={row.original.question}>
          {row.original.question}
        </span>
      ),
    },
    {
      id: 'hit',
      header: '命中',
      cell: ({ row }) => (
        <StatusTag tone={row.original.hit ? 'success' : 'danger'} label={row.original.hit ? '命中' : '未命中'} />
      ),
    },
    {
      id: 'recall',
      header: '召回率',
      cell: ({ row }) => <span className="num text-ink-2">{percent(row.original.recallAtK)}</span>,
    },
    {
      id: 'citation',
      header: '引用合规',
      cell: ({ row }) => (
        <StatusTag
          tone={row.original.citationCompliant ? 'success' : 'warning'}
          label={row.original.citationCompliant ? '合规' : '待优化'}
        />
      ),
    },
    {
      id: 'latency',
      header: '耗时',
      cell: ({ row }) => <span className="num text-xs text-ink-3">{row.original.latencyMs} ms</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="知识库评测与检索增强"
        description="持续验证知识库召回率、命中率与引用合规率，并通过抽屉按需调优检索增强参数与评测用例。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => setSettingsDrawerOpen(true)}>
              <SlidersHorizontal className="h-4 w-4" /> 检索配置
            </Button>
            <Button variant="outline" onClick={() => setCasesDrawerOpen(true)}>
              <ListChecks className="h-4 w-4" /> 用例管理（{cases.length}）
            </Button>
            <Button onClick={() => runEval.mutate()} disabled={runEval.isPending || cases.length === 0}>
              <Play className="h-4 w-4" />
              {runEval.isPending ? '评测中…' : '运行全部用例'}
            </Button>
          </div>
        }
      />

      {/* 当前检索策略紧凑摘要条 */}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3.5 text-xs text-ink-2">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              OCR 策略：<strong className="text-ink">{OCR_POLICY_LABEL[settings.ocrPolicy]}</strong>
            </span>
            <span>
              问题改写：<strong className="text-ink">{settings.queryRewriteEnabled ? '已开启' : '未开启'}</strong>
            </span>
            <span>
              结果重排：<strong className="text-ink">{settings.rerankEnabled ? '已开启' : '未开启'}</strong>
            </span>
            <span>
              视觉回传：<strong className="text-ink">{settings.visionEnabled ? '已开启' : '未开启'}</strong>
            </span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setSettingsDrawerOpen(true)}>
            调整策略
          </Button>
        </CardContent>
      </Card>

      {/* 首屏主体：评测历史 + 评测报告前置 */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
        <Card className="h-fit">
          <CardHeader>
            <CardTitle>评测历史</CardTitle>
            <CardDescription>点击任一历史批次查看指标变化与明细。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {runsQuery.isLoading ? (
              <p className="text-sm text-ink-3">加载中…</p>
            ) : runs.length === 0 ? (
              <p className="text-sm text-ink-3">暂无评测运行记录，点击右上角运行评测。</p>
            ) : (
              runs.map((run: KbEvalRunSummary) => (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => openRun.mutate(run.id)}
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-left text-sm transition ${
                    activeRun?.id === run.id
                      ? 'border-primary/50 bg-primary/8'
                      : 'border-line bg-surface hover:bg-muted/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="num font-semibold text-ink">命中 {percent(run.hitRate)}</span>
                    <StatusTag
                      label={
                        run.status === 'succeeded'
                          ? '成功'
                          : run.status === 'degraded'
                            ? '部分失败'
                            : run.status === 'failed'
                              ? '失败'
                              : '运行中'
                      }
                      tone={
                        run.status === 'succeeded'
                          ? 'success'
                          : run.status === 'failed'
                            ? 'danger'
                            : 'warning'
                      }
                    />
                  </div>
                  <p className="num mt-1 text-xs text-ink-3">
                    {formatTime(run.createdAt)} · {run.totalCases} 条 · {(run.avgLatencyMs / 1000).toFixed(2)}s
                  </p>
                </button>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FlaskConical className="h-4 w-4 text-primary" />
              评测报告
            </CardTitle>
            <CardDescription>
              {activeRun
                ? `${formatTime(activeRun.createdAt)} · 共 ${activeRun.totalCases} 条用例，命中 ${activeRun.hitCount} 条`
                : '运行评测或从左侧选择历史报告查看指标与失败明细。'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {!activeRun ? (
              <p className="py-10 text-center text-sm text-ink-3">暂未选中评测报告</p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  {[
                    {
                      label: '命中率',
                      value: percent(activeRun.report.metrics.hitRate),
                      delta: deltaText(activeRun.report.metrics.hitRate, activeRun.comparison.previous?.hitRate),
                    },
                    {
                      label: '召回率 Recall@K',
                      value: percent(activeRun.report.metrics.recallAtK),
                      delta: deltaText(activeRun.report.metrics.recallAtK, activeRun.comparison.previous?.recallAtK),
                    },
                    {
                      label: '引用合规率',
                      value: percent(activeRun.report.metrics.citationComplianceRate),
                      delta: deltaText(
                        activeRun.report.metrics.citationComplianceRate,
                        activeRun.comparison.previous?.citationComplianceRate,
                      ),
                    },
                    {
                      label: '平均延迟',
                      value: `${activeRun.report.metrics.avgLatencyMs} ms`,
                      delta: deltaText(
                        activeRun.report.metrics.avgLatencyMs,
                        activeRun.comparison.previous?.avgLatencyMs,
                        false,
                      ),
                    },
                  ].map((m) => (
                    <div key={m.label} className="rounded-xl border border-line bg-muted/45 p-3">
                      <p className="text-xs text-ink-3">{m.label}</p>
                      <p className="num mt-1 text-lg font-semibold text-ink">{m.value}</p>
                      <p className="num mt-0.5 text-xs text-ink-3">较上次：{m.delta}</p>
                    </div>
                  ))}
                </div>

                {activeRun.report.cases.filter((item) => !item.hit || !item.citationCompliant || item.error).length >
                0 ? (
                  <div className="space-y-2">
                    <p className="text-[13px] font-semibold text-ink">未达标明细</p>
                    {activeRun.report.cases
                      .filter((item) => !item.hit || !item.citationCompliant || item.error)
                      .map((item) => (
                        <div
                          key={item.caseId}
                          className="rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-sm"
                        >
                          <p className="font-medium text-ink">{item.question}</p>
                          <p className="num mt-1 text-xs text-ink-2">
                            {item.error
                              ? `执行失败：${item.error}`
                              : `命中=${item.hit ? '是' : '否'} · 召回率=${percent(item.recallAtK)} · 引用合规=${item.citationCompliant ? '是' : '否'}`}
                          </p>
                        </div>
                      ))}
                  </div>
                ) : (
                  <p className="text-sm font-medium text-success">本次全部用例均命中且引用合规。</p>
                )}

                <DataTable
                  columns={caseResultColumns}
                  data={activeRun.report.cases}
                  rowKey={(row) => row.caseId}
                  emptyTitle="本次无用例明细"
                />
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 抽屉 1：检索增强配置 */}
      <FormDrawer
        open={settingsDrawerOpen}
        title="检索增强配置"
        description="配置 OCR 策略、截图折减系数、问题改写、重排与视觉图片回传。"
        width="md"
        onClose={() => setSettingsDrawerOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setSettingsDrawerOpen(false)}>
              取消
            </Button>
            <Button onClick={() => saveSettings.mutate()} disabled={saveSettings.isPending}>
              <Save className="h-4 w-4" /> {saveSettings.isPending ? '保存中…' : '保存检索配置'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="OCR 文本入库策略" hint="推荐防向量污染模式：仅存元数据不直接污染正文向量">
            <Select
              value={settings.ocrPolicy}
              onChange={(event) =>
                setSettings((prev) => ({
                  ...prev,
                  ocrPolicy: event.target.value as KbRetrievalSettings['ocrPolicy'],
                }))
              }
            >
              <option value="auto">auto（防向量污染，推荐）</option>
              <option value="caption_only">caption_only（仅图片说明）</option>
              <option value="full">full（OCR 全文并入向量）</option>
            </Select>
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="截图命中折减系数（0~1）">
              <Input
                type="number"
                min={0}
                max={1}
                step={0.05}
                className="num"
                value={settings.screenshotScoreFactor}
                onChange={(event) =>
                  setSettings((prev) => ({ ...prev, screenshotScoreFactor: Number(event.target.value) }))
                }
              />
            </FormField>
            <FormField label="OCR 超时阈值（毫秒）">
              <Input
                type="number"
                min={1000}
                max={60000}
                step={500}
                className="num"
                value={settings.ocrTimeoutMs}
                onChange={(event) =>
                  setSettings((prev) => ({ ...prev, ocrTimeoutMs: Number(event.target.value) }))
                }
              />
            </FormField>
          </div>
          <div className="space-y-3 rounded-xl border border-line bg-muted/45 p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[13px] font-medium text-ink">启用问题改写（Query Rewrite）</p>
                <p className="text-xs text-ink-3">将口语提问转为精准检索词，失败时自动回退原问题</p>
              </div>
              <Switch
                checked={settings.queryRewriteEnabled}
                onChange={(checked) => setSettings((prev) => ({ ...prev, queryRewriteEnabled: checked }))}
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
              <div>
                <p className="text-[13px] font-medium text-ink">启用结果重排（Rerank）</p>
                <p className="text-xs text-ink-3">对召回候选片段进行语义精排，提升首位命中率</p>
              </div>
              <Switch
                checked={settings.rerankEnabled}
                onChange={(checked) => setSettings((prev) => ({ ...prev, rerankEnabled: checked }))}
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
              <div>
                <p className="text-[13px] font-medium text-ink">视觉模型图片回传</p>
                <p className="text-xs text-ink-3">问答命中带图文档时最多附带 3 张关键配图</p>
              </div>
              <Switch
                checked={settings.visionEnabled}
                onChange={(checked) => setSettings((prev) => ({ ...prev, visionEnabled: checked }))}
              />
            </div>
          </div>
        </div>
      </FormDrawer>

      {/* 抽屉 2：评测用例管理 */}
      <FormDrawer
        open={casesDrawerOpen}
        title={`评测用例管理（${cases.length}）`}
        description="维护标准问答回归集，验证知识库更新或策略调整后的真实召回表现。"
        width="lg"
        onClose={() => setCasesDrawerOpen(false)}
      >
        <div className="space-y-5">
          <div className="space-y-3 rounded-xl border border-line bg-muted/45 p-4">
            <p className="text-[13px] font-semibold text-ink">新增评测用例</p>
            <FormField label="测试问题" required>
              <Textarea
                rows={2}
                placeholder="例如：差旅住宿报销标准是多少？"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
            </FormField>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="期望命中关键词" hint="逗号分隔，可选">
                <Input
                  placeholder="差旅, 住宿标准"
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                />
              </FormField>
              <FormField label="期望文档编号" hint="逗号分隔，可选">
                <Input
                  className="num"
                  placeholder="doc-1, doc-2"
                  value={docIds}
                  onChange={(e) => setDocIds(e.target.value)}
                />
              </FormField>
            </div>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <FormField label="召回条数 (topK)" className="w-32">
                <Input
                  type="number"
                  min={1}
                  max={20}
                  className="num"
                  value={topK}
                  onChange={(e) => setTopK(Number(e.target.value))}
                />
              </FormField>
              <Button
                disabled={createCase.isPending || !question.trim()}
                onClick={() => createCase.mutate()}
              >
                <Plus className="h-4 w-4" /> {createCase.isPending ? '添加中…' : '添加用例'}
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            {cases.map((item) => (
              <div
                key={item.id}
                className="flex items-start justify-between gap-3 rounded-xl border border-line bg-surface px-3.5 py-3"
              >
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-medium text-ink">{item.question}</p>
                  <p className="num text-xs text-ink-3">
                    topK={item.topK}
                    {item.expectedKeywords.length > 0 ? ` · 关键词：${item.expectedKeywords.join('、')}` : ''}
                    {item.expectedDocIds.length > 0
                      ? ` · 文档：${item.expectedDocIds.map((id) => id.slice(0, 8)).join('、')}`
                      : ''}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="删除用例"
                  onClick={() => setDeleteConfirmCase({ id: item.id, question: item.question })}
                >
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              </div>
            ))}
            {!casesQuery.isLoading && cases.length === 0 && (
              <p className="py-6 text-center text-sm text-ink-3">暂无评测用例，可在上方添加第一条。</p>
            )}
          </div>
        </div>
      </FormDrawer>

      {/* 删除评测用例确认弹窗 */}
      <ConfirmDialog
        open={Boolean(deleteConfirmCase)}
        title="确认删除评测用例"
        description={
          deleteConfirmCase ? `删除用例「${deleteConfirmCase.question}」后，后续评测将不再校验该问题。` : ''
        }
        tone="danger"
        confirmLabel="确认删除"
        loading={deleteCase.isPending}
        onClose={() => setDeleteConfirmCase(null)}
        onConfirm={() => {
          if (deleteConfirmCase) deleteCase.mutate(deleteConfirmCase.id);
        }}
      />
    </div>
  );
}
