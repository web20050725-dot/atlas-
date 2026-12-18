import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, ClipboardList, MessageSquare, Send, UserX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { collabApi } from '@/features/collab/api';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

const inputClass =
  'w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-slate-400';

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function todayString(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  return new Date(now.getTime() - offset * 60_000).toISOString().slice(0, 10);
}

export default function ReportsPage() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user) as
    | { id?: string; permissions?: string[]; isConfigAdmin?: boolean }
    | null;
  const canReview = Boolean(user?.isConfigAdmin || user?.permissions?.includes('collab:report:review'));

  const [scope, setScope] = useState<'mine' | 'team'>('mine');
  const [templateCode, setTemplateCode] = useState('daily');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [reviewComment, setReviewComment] = useState('');
  const [commentText, setCommentText] = useState('');
  const [missingDate, setMissingDate] = useState(todayString());

  const templatesQuery = useQuery({
    queryKey: queryKeys.collab.reportTemplates,
    queryFn: collabApi.reportTemplates,
  });
  const reportsQuery = useQuery({
    queryKey: queryKeys.collab.reports({ scope }),
    queryFn: () => collabApi.reports({ scope, pageSize: 50 }),
    retry: false,
  });
  const detailQuery = useQuery({
    queryKey: queryKeys.collab.report(selectedReportId ?? ''),
    queryFn: () => collabApi.reportDetail(selectedReportId!),
    enabled: Boolean(selectedReportId),
  });
  const missingQuery = useQuery({
    queryKey: queryKeys.collab.missingReports({ date: missingDate }),
    queryFn: () => collabApi.missingReports({ date: missingDate, templateCode: 'daily' }),
    enabled: canReview,
    retry: false,
  });

  const activeTemplate = useMemo(
    () => (templatesQuery.data ?? []).find((item) => item.code === templateCode),
    [templatesQuery.data, templateCode],
  );

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.collab.all });
  };

  const createMutation = useMutation({
    mutationFn: () =>
      collabApi.createReport({
        templateCode,
        title: title.trim() || `${activeTemplate?.name ?? '工作汇报'} ${todayString()}`,
        content: content.trim() || Object.values(fieldValues).filter(Boolean).join('\n'),
        dataJson: fieldValues,
      }),
    onSuccess: () => {
      toast.success('汇报已提交');
      setTitle('');
      setContent('');
      setFieldValues({});
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const reviewMutation = useMutation({
    mutationFn: () => collabApi.reviewReport(selectedReportId!, reviewComment.trim()),
    onSuccess: () => {
      toast.success('批阅已完成');
      setReviewComment('');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const commentMutation = useMutation({
    mutationFn: () => collabApi.addReportComment(selectedReportId!, commentText.trim()),
    onSuccess: () => {
      toast.success('评论已发送');
      setCommentText('');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const leaveMutation = useMutation({
    mutationFn: (userId: string) =>
      collabApi.addLeaveDays({ userId, dates: [missingDate], reason: '请假（主管登记）' }),
    onSuccess: () => {
      toast.success('已登记请假并从应提交名单排除');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const canSubmit =
    Boolean(templateCode) &&
    Boolean(content.trim() || Object.values(fieldValues).some((value) => value.trim())) &&
    !createMutation.isPending;

  return (
    <div className="space-y-5">
      <PageHeader
        title="汇报"
        description="日报、周报、月报与班次交接汇报，支持主管批阅评论、未交统计（排除请假/停用账号）与自动提醒。"
      />

      <div className="grid gap-4 xl:grid-cols-[1fr_420px]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ClipboardList className="h-4 w-4" /> 提交汇报
              </CardTitle>
              <CardDescription>选择模板填写并提交，同一模板同一日期仅可提交一次。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <select
                  className={inputClass}
                  value={templateCode}
                  onChange={(event) => {
                    setTemplateCode(event.target.value);
                    setFieldValues({});
                  }}
                >
                  {(templatesQuery.data ?? []).map((template) => (
                    <option key={template.code} value={template.code}>
                      {template.name}
                    </option>
                  ))}
                </select>
                <input
                  className={inputClass}
                  placeholder="标题（可选，默认自动生成）"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </div>
              {(activeTemplate?.fields ?? []).map((field) => (
                <div key={field.code} className="space-y-1">
                  <label className="text-xs font-medium text-ink-2">
                    {field.label}
                    {field.required ? ' *' : ''}
                  </label>
                  {field.type === 'textarea' ? (
                    <textarea
                      className={`${inputClass} min-h-[70px]`}
                      placeholder={field.placeholder}
                      value={fieldValues[field.code] ?? ''}
                      onChange={(event) =>
                        setFieldValues((prev) => ({ ...prev, [field.code]: event.target.value }))
                      }
                    />
                  ) : (
                    <input
                      className={inputClass}
                      placeholder={field.placeholder}
                      value={fieldValues[field.code] ?? ''}
                      onChange={(event) =>
                        setFieldValues((prev) => ({ ...prev, [field.code]: event.target.value }))
                      }
                    />
                  )}
                </div>
              ))}
              <textarea
                className={`${inputClass} min-h-[100px]`}
                placeholder="汇报正文（可补充详细说明）"
                value={content}
                onChange={(event) => setContent(event.target.value)}
              />
              <Button disabled={!canSubmit} onClick={() => createMutation.mutate()}>
                <Send className="mr-1 h-3.5 w-3.5" /> 提交汇报
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle>汇报记录</CardTitle>
                <div className="flex gap-1">
                  <Button size="sm" variant={scope === 'mine' ? 'primary' : 'ghost'} onClick={() => setScope('mine')}>
                    我的汇报
                  </Button>
                  {canReview && (
                    <Button size="sm" variant={scope === 'team' ? 'primary' : 'ghost'} onClick={() => setScope('team')}>
                      团队汇报
                    </Button>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {(reportsQuery.data?.items ?? []).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedReportId(item.id)}
                  className={`w-full rounded-control border px-3 py-2 text-left transition ${
                    selectedReportId === item.id ? 'border-slate-400 bg-muted' : 'border-line hover:bg-muted'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-ink">
                      {item.title}
                      <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-ink-2">
                        {item.templateName}
                      </span>
                    </p>
                    <span className={`text-xs ${item.status === 'reviewed' ? 'text-emerald-600' : 'text-amber-600'}`}>
                      {item.status === 'reviewed' ? '已批阅' : '已提交'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-ink-3">
                    {item.authorName ?? item.authorUsername} · {item.reportDate} · 评论 {item.commentCount}
                  </p>
                </button>
              ))}
              {!reportsQuery.isLoading && (reportsQuery.data?.items ?? []).length === 0 && (
                <p className="text-sm text-ink-3">暂无汇报记录</p>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          {selectedReportId && detailQuery.data && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{detailQuery.data.title}</CardTitle>
                <CardDescription>
                  {detailQuery.data.authorName ?? detailQuery.data.authorUsername} · {detailQuery.data.reportDate} ·{' '}
                  {detailQuery.data.templateName}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="whitespace-pre-wrap rounded-control bg-muted p-3 text-sm text-ink">
                  {detailQuery.data.content}
                </p>
                {detailQuery.data.status === 'reviewed' && (
                  <div className="rounded-control border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                    <p className="flex items-center gap-1 font-medium">
                      <CheckCircle2 className="h-3.5 w-3.5" /> {detailQuery.data.reviewerName ?? '主管'} 已批阅 ·{' '}
                      {formatTime(detailQuery.data.reviewedAt)}
                    </p>
                    {detailQuery.data.reviewComment && <p className="mt-1">{detailQuery.data.reviewComment}</p>}
                  </div>
                )}
                {canReview && detailQuery.data.authorId !== user?.id && (
                  <div className="space-y-2">
                    <textarea
                      className={`${inputClass} min-h-[60px]`}
                      placeholder="批阅意见（可选）"
                      value={reviewComment}
                      onChange={(event) => setReviewComment(event.target.value)}
                    />
                    <Button size="sm" disabled={reviewMutation.isPending} onClick={() => reviewMutation.mutate()}>
                      批阅该汇报
                    </Button>
                  </div>
                )}
                <div className="space-y-2 border-t border-line pt-3">
                  <p className="flex items-center gap-1 text-xs font-medium text-ink-2">
                    <MessageSquare className="h-3.5 w-3.5" /> 评论（{detailQuery.data.comments?.length ?? 0}）
                  </p>
                  {(detailQuery.data.comments ?? []).map((comment) => (
                    <div key={comment.id} className="rounded-control bg-muted px-3 py-2 text-xs text-ink-2">
                      <p className="font-medium text-ink">{comment.authorName ?? '成员'}</p>
                      <p className="mt-0.5 whitespace-pre-wrap">{comment.content}</p>
                      <p className="mt-0.5 text-[11px] text-ink-3">{formatTime(comment.createdAt)}</p>
                    </div>
                  ))}
                  <div className="flex gap-2">
                    <input
                      className={inputClass}
                      placeholder="写评论…"
                      value={commentText}
                      onChange={(event) => setCommentText(event.target.value)}
                    />
                    <Button
                      size="sm"
                      disabled={!commentText.trim() || commentMutation.isPending}
                      onClick={() => commentMutation.mutate()}
                    >
                      发送
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {canReview && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <UserX className="h-4 w-4" /> 未交统计
                </CardTitle>
                <CardDescription>自动排除已登记请假与停用账号。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <input
                  type="date"
                  className={inputClass}
                  value={missingDate}
                  onChange={(event) => setMissingDate(event.target.value)}
                />
                {missingQuery.data && (
                  <>
                    <div className="grid grid-cols-3 gap-2 text-center text-xs">
                      <div className="rounded-control bg-muted p-2">
                        <p className="text-ink-3">应提交</p>
                        <p className="text-base font-semibold text-ink">{missingQuery.data.expectedCount}</p>
                      </div>
                      <div className="rounded-control bg-muted p-2">
                        <p className="text-ink-3">已提交</p>
                        <p className="text-base font-semibold text-emerald-600">{missingQuery.data.submittedCount}</p>
                      </div>
                      <div className="rounded-control bg-muted p-2">
                        <p className="text-ink-3">未提交</p>
                        <p className="text-base font-semibold text-rose-600">{missingQuery.data.missingCount}</p>
                      </div>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-ink-2">未交名单（{missingQuery.data.missingCount}）</p>
                      {missingQuery.data.missing.map((row) => (
                        <div key={row.userId} className="flex items-center justify-between rounded-control border border-line px-2 py-1.5 text-xs">
                          <span className="text-ink">
                            {row.name}（{row.username}）
                          </span>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={leaveMutation.isPending}
                            onClick={() => leaveMutation.mutate(row.userId)}
                          >
                            标记请假
                          </Button>
                        </div>
                      ))}
                      {missingQuery.data.missing.length === 0 && <p className="text-xs text-emerald-600">全部已提交</p>}
                    </div>
                    {missingQuery.data.excludedLeave.length > 0 && (
                      <p className="text-xs text-ink-3">
                        请假排除：{missingQuery.data.excludedLeave.map((row) => row.name).join('、')}
                      </p>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}