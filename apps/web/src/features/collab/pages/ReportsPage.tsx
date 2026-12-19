import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, MessageSquare, Plus, Send } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  DataTable,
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
} from '@atlas/ui-web';
import { Card, CardContent } from '@/components/ui/card';
import { collabApi, type ReportListItem } from '@/features/collab/api';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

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

type ReportTab = 'mine' | 'team' | 'missing';

export default function ReportsPage() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user) as
    | { id?: string; permissions?: string[]; isConfigAdmin?: boolean }
    | null;
  const canReview = Boolean(user?.isConfigAdmin || user?.permissions?.includes('collab:report:review'));

  /* 页签与筛选 */
  const [activeTab, setActiveTab] = useState<ReportTab>('mine');
  const [filters, setFilters] = useState<FilterValues>({
    keyword: '',
    templateCode: '',
    status: '',
  });
  const [missingDate, setMissingDate] = useState(todayString());

  /* 抽屉与弹窗 */
  const [createOpen, setCreateOpen] = useState(false);
  const [templateCode, setTemplateCode] = useState('daily');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});

  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [reviewComment, setReviewComment] = useState('');
  const [commentText, setCommentText] = useState('');
  const [leaveTarget, setLeaveTarget] = useState<{ userId: string; name: string } | null>(null);

  const listScope: 'mine' | 'team' = activeTab === 'team' ? 'team' : 'mine';

  const templatesQuery = useQuery({
    queryKey: queryKeys.collab.reportTemplates,
    queryFn: collabApi.reportTemplates,
  });
  const reportsQuery = useQuery({
    queryKey: queryKeys.collab.reports({ scope: listScope }),
    queryFn: () => collabApi.reports({ scope: listScope, pageSize: 50 }),
    enabled: activeTab !== 'missing',
    retry: false,
  });
  const detailQuery = useQuery({
    queryKey: queryKeys.collab.report(selectedReportId ?? ''),
    queryFn: () => collabApi.reportDetail(selectedReportId ?? ''),
    enabled: Boolean(selectedReportId),
  });
  const missingQuery = useQuery({
    queryKey: queryKeys.collab.missingReports({ date: missingDate }),
    queryFn: () => collabApi.missingReports({ date: missingDate, templateCode: 'daily' }),
    enabled: canReview && activeTab === 'missing',
    retry: false,
  });

  const activeTemplate = useMemo(
    () => (templatesQuery.data ?? []).find((item) => item.code === templateCode),
    [templatesQuery.data, templateCode],
  );

  const filterFields: FilterField[] = useMemo(
    () => [
      { key: 'keyword', label: '关键词', placeholder: '搜索汇报标题、内容或汇报人…' },
      {
        key: 'templateCode',
        label: '汇报类型',
        type: 'select',
        options: (templatesQuery.data ?? []).map((tpl) => ({ value: tpl.code, label: tpl.name })),
      },
      {
        key: 'status',
        label: '批阅状态',
        type: 'select',
        options: [
          { value: 'submitted', label: '待批阅' },
          { value: 'reviewed', label: '已批阅' },
        ],
      },
    ],
    [templatesQuery.data],
  );

  const filteredReports = useMemo(() => {
    const kw = (filters.keyword ?? '').trim().toLowerCase();
    return (reportsQuery.data?.items ?? []).filter((item) => {
      if (filters.templateCode && item.templateCode !== filters.templateCode) return false;
      if (filters.status && item.status !== filters.status) return false;
      if (
        kw &&
        !item.title.toLowerCase().includes(kw) &&
        !(item.authorName ?? '').toLowerCase().includes(kw) &&
        !item.contentPreview.toLowerCase().includes(kw)
      ) {
        return false;
      }
      return true;
    });
  }, [reportsQuery.data, filters]);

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
      setCreateOpen(false);
      setTitle('');
      setContent('');
      setFieldValues({});
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const reviewMutation = useMutation({
    mutationFn: () => collabApi.reviewReport(selectedReportId ?? '', reviewComment.trim()),
    onSuccess: () => {
      toast.success('批阅已完成');
      setReviewComment('');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const commentMutation = useMutation({
    mutationFn: () => collabApi.addReportComment(selectedReportId ?? '', commentText.trim()),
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
      setLeaveTarget(null);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const canSubmit =
    Boolean(templateCode) &&
    Boolean(content.trim() || Object.values(fieldValues).some((value) => value.trim())) &&
    !createMutation.isPending;

  const reportColumns: Array<DataTableColumn<ReportListItem>> = [
    {
      id: 'title',
      header: '汇报标题',
      cell: ({ row }) => (
        <div className="min-w-[220px]">
          <p className="font-medium text-ink">{row.original.title}</p>
          <p className="mt-0.5 line-clamp-1 text-xs text-ink-3">{row.original.contentPreview}</p>
        </div>
      ),
    },
    {
      id: 'template',
      header: '类型',
      cell: ({ row }) => <StatusTag tone="info" label={row.original.templateName} />,
    },
    {
      id: 'author',
      header: '汇报人',
      cell: ({ row }) => (
        <span className="text-ink-2">
          {row.original.authorName ?? row.original.authorUsername ?? '—'}
          {row.original.orgUnitName ? (
            <span className="ml-1 text-xs text-ink-3">· {row.original.orgUnitName}</span>
          ) : null}
        </span>
      ),
    },
    {
      id: 'reportDate',
      header: '汇报日期',
      cell: ({ row }) => <span className="num text-xs text-ink-2">{row.original.reportDate}</span>,
    },
    {
      id: 'status',
      header: '批阅状态',
      cell: ({ row }) => (
        <StatusTag
          tone={row.original.status === 'reviewed' ? 'success' : 'warning'}
          label={row.original.status === 'reviewed' ? '已批阅' : '待批阅'}
        />
      ),
    },
    {
      id: 'comments',
      header: '评论',
      cell: ({ row }) => <span className="num text-ink-2">{row.original.commentCount}</span>,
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
            setSelectedReportId(row.original.id);
          }}
        >
          {canReview && row.original.status !== 'reviewed' && row.original.authorId !== user?.id ? '批阅' : '查看'}
        </Button>
      ),
    },
  ];

  const missingColumns: Array<
    DataTableColumn<{ userId: string; name: string; username: string; orgUnitName: string | null }>
  > = [
    { id: 'name', header: '姓名', cell: ({ row }) => <span className="font-medium text-ink">{row.original.name}</span> },
    { id: 'username', header: '账号', cell: ({ row }) => <span className="num text-ink-2">{row.original.username}</span> },
    { id: 'org', header: '所属部门', cell: ({ row }) => <span className="text-ink-2">{row.original.orgUnitName ?? '—'}</span> },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <Button
          size="sm"
          variant="outline"
          disabled={leaveMutation.isPending}
          onClick={() => setLeaveTarget({ userId: row.original.userId, name: row.original.name })}
        >
          标记请假
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="汇报"
        description="日报、周报与班次交接汇报，支持主管在线批阅、评论互动与未交统计。"
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" /> 提交汇报
          </Button>
        }
      />

      {/* 顶部分段切换 */}
      <div className="inline-flex rounded-control border border-line bg-muted/60 p-1">
        <button
          type="button"
          onClick={() => setActiveTab('mine')}
          className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
            activeTab === 'mine' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
          }`}
        >
          我的汇报
        </button>
        {canReview && (
          <>
            <button
              type="button"
              onClick={() => setActiveTab('team')}
              className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
                activeTab === 'team' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
              }`}
            >
              团队汇报
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('missing')}
              className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
                activeTab === 'missing' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
              }`}
            >
              未交统计
            </button>
          </>
        )}
      </div>

      {activeTab !== 'missing' ? (
        <>
          <FilterBar
            fields={filterFields}
            value={filters}
            onChange={setFilters}
            onReset={() => setFilters({ keyword: '', templateCode: '', status: '' })}
          />

          <DataTable
            columns={reportColumns}
            data={filteredReports}
            rowKey={(row) => row.id}
            loading={reportsQuery.isLoading}
            onRowClick={(row) => setSelectedReportId(row.id)}
            emptyTitle="暂无汇报记录"
            emptyDescription="点击右上角「提交汇报」填写今日工作进展。"
          />
        </>
      ) : (
        <div className="space-y-4">
          <FilterBar
            fields={[{ key: 'date', label: '统计日期', type: 'date' }]}
            value={{ date: missingDate }}
            onChange={(next) => {
              if (next.date) setMissingDate(next.date);
            }}
            extra={<span className="text-xs text-ink-3">自动排除已登记请假与停用账号</span>}
          />

          {missingQuery.data && (
            <>
              <div className="grid gap-4 sm:grid-cols-3">
                <Card>
                  <CardContent className="py-4">
                    <p className="text-xs text-ink-3">应提交人数</p>
                    <p className="num mt-1 text-2xl font-bold text-ink">{missingQuery.data.expectedCount}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="py-4">
                    <p className="text-xs text-ink-3">已按时提交</p>
                    <p className="num mt-1 text-2xl font-bold text-success">{missingQuery.data.submittedCount}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="py-4">
                    <p className="text-xs text-ink-3">尚未提交</p>
                    <p className="num mt-1 text-2xl font-bold text-danger">{missingQuery.data.missingCount}</p>
                  </CardContent>
                </Card>
              </div>

              <DataTable
                columns={missingColumns}
                data={missingQuery.data.missing}
                rowKey={(row) => row.userId}
                loading={missingQuery.isLoading}
                emptyTitle="当日全员已提交"
                emptyDescription="所有应提交成员均已完成汇报登记。"
              />

              {missingQuery.data.excludedLeave.length > 0 && (
                <p className="text-xs text-ink-3">
                  已排除请假人员：{missingQuery.data.excludedLeave.map((row) => row.name).join('、')}
                </p>
              )}
            </>
          )}
        </div>
      )}

      {/* 提交汇报抽屉 */}
      <FormDrawer
        open={createOpen}
        title="提交汇报"
        description="选择汇报模板填写，同一模板同一日期仅可提交一次。"
        width="lg"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button disabled={!canSubmit} onClick={() => createMutation.mutate()}>
              <Send className="h-3.5 w-3.5" /> {createMutation.isPending ? '提交中…' : '提交汇报'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="汇报模板" required>
              <Select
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
              </Select>
            </FormField>
            <FormField label="汇报标题" hint="留空则按模板与日期自动生成">
              <Input
                placeholder="例如：一号产线工艺核验日报"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </FormField>
          </div>

          {(activeTemplate?.fields ?? []).map((field) => (
            <FormField key={field.code} label={field.label} required={field.required}>
              {field.type === 'textarea' ? (
                <Textarea
                  rows={3}
                  placeholder={field.placeholder}
                  value={fieldValues[field.code] ?? ''}
                  onChange={(event) =>
                    setFieldValues((prev) => ({ ...prev, [field.code]: event.target.value }))
                  }
                />
              ) : (
                <Input
                  placeholder={field.placeholder}
                  value={fieldValues[field.code] ?? ''}
                  onChange={(event) =>
                    setFieldValues((prev) => ({ ...prev, [field.code]: event.target.value }))
                  }
                />
              )}
            </FormField>
          ))}

          <FormField label="补充说明">
            <Textarea
              rows={4}
              placeholder="补充详细工作背景、数据说明或需协助事项"
              value={content}
              onChange={(event) => setContent(event.target.value)}
            />
          </FormField>
        </div>
      </FormDrawer>

      {/* 汇报详情与批阅抽屉 */}
      <FormDrawer
        open={Boolean(selectedReportId)}
        title={detailQuery.data?.title ?? '汇报详情'}
        description={
          detailQuery.data
            ? `${detailQuery.data.authorName ?? detailQuery.data.authorUsername} · ${detailQuery.data.reportDate} · ${detailQuery.data.templateName}`
            : undefined
        }
        width="lg"
        onClose={() => {
          setSelectedReportId(null);
          setReviewComment('');
          setCommentText('');
        }}
      >
        {detailQuery.data && (
          <div className="space-y-5">
            <div className="whitespace-pre-wrap rounded-xl border border-line bg-surface p-4 text-sm leading-7 text-ink">
              {detailQuery.data.content}
            </div>

            {detailQuery.data.status === 'reviewed' && (
              <div className="rounded-xl border border-success/25 bg-success/10 p-4">
                <p className="flex items-center gap-1.5 text-[13px] font-medium text-success">
                  <CheckCircle2 className="h-4 w-4" />
                  {detailQuery.data.reviewerName ?? '主管'} 已批阅 ·{' '}
                  <span className="num">{formatTime(detailQuery.data.reviewedAt)}</span>
                </p>
                {detailQuery.data.reviewComment && (
                  <p className="mt-1.5 text-sm text-ink">{detailQuery.data.reviewComment}</p>
                )}
              </div>
            )}

            {canReview && detailQuery.data.authorId !== user?.id && (
              <div className="space-y-3 rounded-xl border border-line bg-muted/45 p-4">
                <FormField label="主管批阅意见">
                  <Textarea
                    rows={3}
                    placeholder="填写批阅建议或表扬意见（可选）"
                    value={reviewComment}
                    onChange={(event) => setReviewComment(event.target.value)}
                  />
                </FormField>
                <Button size="sm" disabled={reviewMutation.isPending} onClick={() => reviewMutation.mutate()}>
                  {reviewMutation.isPending ? '提交中…' : '确认批阅'}
                </Button>
              </div>
            )}

            <div className="space-y-3 border-t border-line pt-4">
              <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                <MessageSquare className="h-4 w-4 text-ink-3" /> 评论（{detailQuery.data.comments?.length ?? 0}）
              </p>
              <div className="space-y-2.5">
                {(detailQuery.data.comments ?? []).map((comment) => (
                  <div key={comment.id} className="rounded-xl border border-line bg-muted/45 px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-ink">{comment.authorName ?? '成员'}</span>
                      <span className="num text-xs text-ink-3">{formatTime(comment.createdAt)}</span>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-ink-2">{comment.content}</p>
                  </div>
                ))}
                {(detailQuery.data.comments ?? []).length === 0 && (
                  <p className="text-sm text-ink-3">暂无评论</p>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  placeholder="写评论…"
                  value={commentText}
                  onChange={(event) => setCommentText(event.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && commentText.trim() && !commentMutation.isPending) {
                      commentMutation.mutate();
                    }
                  }}
                />
                <Button
                  disabled={!commentText.trim() || commentMutation.isPending}
                  onClick={() => commentMutation.mutate()}
                >
                  发送
                </Button>
              </div>
            </div>
          </div>
        )}
      </FormDrawer>

      {/* 标记请假二次确认 */}
      <ConfirmDialog
        open={Boolean(leaveTarget)}
        title="确认标记请假"
        description={
          leaveTarget
            ? `将「${leaveTarget.name}」在 ${missingDate} 标记为请假，并从当日应提交日报统计中排除？`
            : ''
        }
        confirmLabel="确认标记"
        loading={leaveMutation.isPending}
        onClose={() => setLeaveTarget(null)}
        onConfirm={() => {
          if (leaveTarget) leaveMutation.mutate(leaveTarget.userId);
        }}
      />
    </div>
  );
}
