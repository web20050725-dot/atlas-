import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FlaskConical, Play, Save, Trash2 } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import {
  agentApi,
  type KbEvalRunDetail,
  type KbEvalRunSummary,
  type KbRetrievalSettings,
} from '@/features/agent/api';
import { queryKeys } from '@/lib/query';

const inputClass =
  'w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-slate-400';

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

export default function KbEvalPage() {
  const queryClient = useQueryClient();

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

  return (
    <div className="space-y-5">
      <PageHeader
        title="知识库评测与检索增强"
        description="配置 OCR 防污染策略、Query Rewrite、Rerank 与视觉回传，并用评测用例持续验证召回率与引用合规率。"
        actions={
          <Button onClick={() => runEval.mutate()} disabled={runEval.isPending || cases.length === 0}>
            <Play className="mr-1 h-4 w-4" />
            {runEval.isPending ? '评测中…' : '运行全部用例'}
          </Button>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>检索增强配置</CardTitle>
          <CardDescription>
            OCR 策略 auto：OCR 文本仅存元数据不向量化；full：OCR 正文并入向量；caption_only：仅图片说明参与检索。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <label className="space-y-1 text-sm">
              <span className="text-slate-600">OCR 策略</span>
              <select
                className={inputClass}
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
                <option value="full">full（OCR 并入正文向量）</option>
              </select>
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-slate-600">截图命中折减系数（0-1）</span>
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                className={inputClass}
                value={settings.screenshotScoreFactor}
                onChange={(event) =>
                  setSettings((prev) => ({
                    ...prev,
                    screenshotScoreFactor: Number(event.target.value),
                  }))
                }
              />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-slate-600">OCR 超时（毫秒）</span>
              <input
                type="number"
                min={1000}
                max={60000}
                step={500}
                className={inputClass}
                value={settings.ocrTimeoutMs}
                onChange={(event) =>
                  setSettings((prev) => ({ ...prev, ocrTimeoutMs: Number(event.target.value) }))
                }
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-6 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={settings.queryRewriteEnabled}
                onChange={(event) =>
                  setSettings((prev) => ({ ...prev, queryRewriteEnabled: event.target.checked }))
                }
              />
              <span>启用 Query Rewrite（失败自动回退原问题）</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={settings.rerankEnabled}
                onChange={(event) =>
                  setSettings((prev) => ({ ...prev, rerankEnabled: event.target.checked }))
                }
              />
              <span>启用 Rerank 重排</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={settings.visionEnabled}
                onChange={(event) =>
                  setSettings((prev) => ({ ...prev, visionEnabled: event.target.checked }))
                }
              />
              <span>视觉模型图片回传（最多 3 张）</span>
            </label>
          </div>
          <div>
            <Button
              variant="outline"
              onClick={() => saveSettings.mutate()}
              disabled={saveSettings.isPending}
            >
              <Save className="mr-1 h-4 w-4" />
              {saveSettings.isPending ? '保存中…' : '保存检索配置'}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>评测用例</CardTitle>
          <CardDescription>
            每条用例配置期望命中的文档 ID 或关键词；评测将真实调用知识库检索并计算 hitRate、recall@K
            与引用合规率。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <textarea
              className={`${inputClass} md:col-span-2`}
              rows={2}
              placeholder="问题，例如：差旅住宿标准是多少？"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
            />
            <input
              className={inputClass}
              placeholder="期望关键词（逗号分隔，可选）"
              value={keywords}
              onChange={(event) => setKeywords(event.target.value)}
            />
            <input
              className={inputClass}
              placeholder="期望文档 ID（逗号分隔，可选）"
              value={docIds}
              onChange={(event) => setDocIds(event.target.value)}
            />
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-sm text-slate-600">
                topK
                <input
                  type="number"
                  min={1}
                  max={20}
                  className="w-24 rounded-md border border-slate-200 px-2 py-1.5 text-sm"
                  value={topK}
                  onChange={(event) => setTopK(Number(event.target.value))}
                />
              </label>
              <Button
                onClick={() => {
                  if (!question.trim()) {
                    toast.error('请填写评测问题');
                    return;
                  }
                  createCase.mutate();
                }}
                disabled={createCase.isPending}
              >
                {createCase.isPending ? '添加中…' : '添加用例'}
              </Button>
            </div>
          </div>

          {casesQuery.isLoading ? (
            <p className="text-sm text-slate-500">用例加载中…</p>
          ) : cases.length === 0 ? (
            <p className="text-sm text-slate-500">暂无评测用例，先添加一条吧。</p>
          ) : (
            <div className="divide-y rounded-md border border-slate-100">
              {cases.map((item) => (
                <div key={item.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0 space-y-1 text-sm">
                    <p className="font-medium text-slate-800">{item.question}</p>
                    <p className="text-xs text-slate-500">
                      topK={item.topK}
                      {item.expectedKeywords.length > 0
                        ? ` · 关键词：${item.expectedKeywords.join('、')}`
                        : ''}
                      {item.expectedDocIds.length > 0
                        ? ` · 文档：${item.expectedDocIds.map((id) => id.slice(0, 8)).join('、')}`
                        : ''}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => deleteCase.mutate(item.id)}
                    disabled={deleteCase.isPending}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>评测历史</CardTitle>
            <CardDescription>点击查看报告与上一次运行对比。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {runsQuery.isLoading ? (
              <p className="text-sm text-slate-500">加载中…</p>
            ) : runs.length === 0 ? (
              <p className="text-sm text-slate-500">暂无评测运行记录。</p>
            ) : (
              runs.map((run: KbEvalRunSummary) => (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => openRun.mutate(run.id)}
                  className={`w-full rounded-md border px-3 py-2 text-left text-sm transition hover:border-slate-300 ${
                    activeRun?.id === run.id ? 'border-slate-400 bg-slate-50' : 'border-slate-100'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">命中 {percent(run.hitRate)}</span>
                    <StatusTag
                      label={run.status === 'succeeded' ? '成功' : run.status === 'degraded' ? '部分失败' : run.status === 'failed' ? '失败' : '运行中'}
                      tone={
                        run.status === 'succeeded'
                          ? 'success'
                          : run.status === 'failed'
                            ? 'danger'
                            : 'warning'
                      }
                    />
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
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
              <FlaskConical className="h-4 w-4" />
              评测报告
            </CardTitle>
            <CardDescription>
              {activeRun
                ? `${formatTime(activeRun.createdAt)} · 共 ${activeRun.totalCases} 条用例，命中 ${activeRun.hitCount} 条`
                : '运行评测或从左侧选择历史报告查看详情。'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {!activeRun ? (
              <p className="text-sm text-slate-500">暂无报告。</p>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-xs text-slate-500">
                        <th className="py-2 pr-3 font-medium">指标</th>
                        <th className="py-2 pr-3 font-medium">本次</th>
                        <th className="py-2 pr-3 font-medium">上次</th>
                        <th className="py-2 font-medium">变化</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b">
                        <td className="py-2 pr-3">命中率 hitRate</td>
                        <td className="py-2 pr-3 font-medium">{percent(activeRun.report.metrics.hitRate)}</td>
                        <td className="py-2 pr-3 text-slate-500">
                          {activeRun.comparison.previous ? percent(activeRun.comparison.previous.hitRate) : '—'}
                        </td>
                        <td className="py-2">{deltaText(activeRun.report.metrics.hitRate, activeRun.comparison.previous?.hitRate)}</td>
                      </tr>
                      <tr className="border-b">
                        <td className="py-2 pr-3">召回率 recall@K</td>
                        <td className="py-2 pr-3 font-medium">{percent(activeRun.report.metrics.recallAtK)}</td>
                        <td className="py-2 pr-3 text-slate-500">
                          {activeRun.comparison.previous ? percent(activeRun.comparison.previous.recallAtK) : '—'}
                        </td>
                        <td className="py-2">{deltaText(activeRun.report.metrics.recallAtK, activeRun.comparison.previous?.recallAtK)}</td>
                      </tr>
                      <tr className="border-b">
                        <td className="py-2 pr-3">引用合规率</td>
                        <td className="py-2 pr-3 font-medium">
                          {percent(activeRun.report.metrics.citationComplianceRate)}
                        </td>
                        <td className="py-2 pr-3 text-slate-500">
                          {activeRun.comparison.previous
                            ? percent(activeRun.comparison.previous.citationComplianceRate)
                            : '—'}
                        </td>
                        <td className="py-2">
                          {deltaText(
                            activeRun.report.metrics.citationComplianceRate,
                            activeRun.comparison.previous?.citationComplianceRate,
                          )}
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 pr-3">平均延迟</td>
                        <td className="py-2 pr-3 font-medium">{activeRun.report.metrics.avgLatencyMs} ms</td>
                        <td className="py-2 pr-3 text-slate-500">
                          {activeRun.comparison.previous ? `${activeRun.comparison.previous.avgLatencyMs} ms` : '—'}
                        </td>
                        <td className="py-2">
                          {deltaText(activeRun.report.metrics.avgLatencyMs, activeRun.comparison.previous?.avgLatencyMs, false)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="space-y-2">
                  <h3 className="text-sm font-medium text-slate-700">失败明细</h3>
                  {activeRun.report.cases.filter((item) => !item.hit || !item.citationCompliant || item.error).length === 0 ? (
                    <p className="text-sm text-emerald-600">全部用例命中且引用合规。</p>
                  ) : (
                    <div className="space-y-2">
                      {activeRun.report.cases
                        .filter((item) => !item.hit || !item.citationCompliant || item.error)
                        .map((item) => (
                          <div key={item.caseId} className="rounded-md border border-amber-200 bg-amber-50/60 px-3 py-2 text-sm">
                            <p className="font-medium text-slate-800">{item.question}</p>
                            <p className="mt-1 text-xs text-slate-600">
                              {item.error
                                ? `执行失败：${item.error}`
                                : `命中=${item.hit ? '是' : '否'} · recall=${percent(item.recallAtK)} · 引用合规=${item.citationCompliant ? '是' : '否'}`}
                            </p>
                          </div>
                        ))}
                    </div>
                  )}
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-xs text-slate-500">
                        <th className="py-2 pr-3 font-medium">用例</th>
                        <th className="py-2 pr-3 font-medium">命中</th>
                        <th className="py-2 pr-3 font-medium">Recall</th>
                        <th className="py-2 pr-3 font-medium">引用合规</th>
                        <th className="py-2 font-medium">延迟</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeRun.report.cases.map((item) => (
                        <tr key={item.caseId} className="border-b last:border-b-0">
                          <td className="max-w-[260px] truncate py-2 pr-3" title={item.question}>
                            {item.question}
                          </td>
                          <td className="py-2 pr-3">{item.hit ? '✓' : '✗'}</td>
                          <td className="py-2 pr-3">{percent(item.recallAtK)}</td>
                          <td className="py-2 pr-3">{item.citationCompliant ? '✓' : '✗'}</td>
                          <td className="py-2">{item.latencyMs} ms</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}