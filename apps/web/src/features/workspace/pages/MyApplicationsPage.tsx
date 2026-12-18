import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { CheckCircle2, Clock3, Loader2, Plus, RotateCcw, Search, XCircle } from 'lucide-react';
import { DataTable, FormDrawer, StatusTag, type DataTableColumn } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
import { workspaceApi, type WorkspaceRecordView } from '../api';

const STATUS_META: Record<
  string,
  { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }
> = {
  draft: { label: '草稿', tone: 'neutral' },
  running: { label: '审批中', tone: 'warning' },
  submitted: { label: '审批中', tone: 'warning' },
  approved: { label: '已通过', tone: 'success' },
  completed: { label: '已完成', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  withdrawn: { label: '已撤回', tone: 'neutral' },
  cancelled: { label: '已取消', tone: 'neutral' },
};

function recordStatusKey(row: WorkspaceRecordView): string {
  const fs = row.flowSummary?.status || row.flowStatus;
  if (fs && fs !== 'none' && fs !== 'draft') return fs;
  return row.status || 'draft';
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export default function MyApplicationsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [keyword, setKeyword] = useState('');
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);

  const objectsQuery = useQuery({
    queryKey: queryKeys.workspace.objects,
    queryFn: workspaceApi.availableObjects,
  });

  const objects = useMemo(
    () => (objectsQuery.data ?? []).filter((item) => item.canRead),
    [objectsQuery.data],
  );

  const activeCode = searchParams.get('object') || objects[0]?.code || '';

  useEffect(() => {
    if (!searchParams.get('object') && objects[0]?.code) {
      const next = new URLSearchParams(searchParams);
      next.set('object', objects[0].code);
      setSearchParams(next, { replace: true });
    }
  }, [objects, searchParams, setSearchParams]);

  const recordsQuery = useQuery({
    queryKey: queryKeys.workspace.records(activeCode, { q: keyword }),
    queryFn: () => workspaceApi.listRecords(activeCode, { q: keyword, page: 1, pageSize: 30 }),
    enabled: Boolean(activeCode),
  });

  const schemaQuery = useQuery({
    queryKey: queryKeys.workspace.objectSchema(activeCode),
    queryFn: () => workspaceApi.objectSchema(activeCode),
    enabled: Boolean(activeCode),
  });

  const detailQuery = useQuery({
    queryKey: queryKeys.workspace.record(activeCode, selectedRecordId ?? ''),
    queryFn: () => workspaceApi.getRecord(activeCode, selectedRecordId ?? ''),
    enabled: Boolean(activeCode && selectedRecordId),
  });

  const withdrawMutation = useMutation({
    mutationFn: (instanceId: string) => workspaceApi.withdrawFlow(instanceId),
    onSuccess: () => {
      toast.success('已撤回该申请');
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspace.records(activeCode) });
      if (selectedRecordId) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.workspace.record(activeCode, selectedRecordId),
        });
      }
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : '撤回失败，请稍后重试');
    },
  });

  const fieldLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const field of schemaQuery.data?.schema.fields ?? []) {
      map.set(field.code, field.name);
    }
    return map;
  }, [schemaQuery.data]);

  const columns: DataTableColumn<WorkspaceRecordView>[] = [
    {
      id: 'serialNo',
      header: '单号',
      cell: ({ row }) => <span className="num text-xs text-ink-2">{row.original.serialNo ?? '—'}</span>,
    },
    {
      id: 'title',
      header: '申请内容',
      cell: ({ row }) => {
        const item = row.original;
        return (
          <span className="font-medium text-ink">
            {item.title || String(item.data?.reason ?? item.data?.title ?? '业务申请单')}
          </span>
        );
      },
    },
    {
      id: 'status',
      header: '审批状态',
      cell: ({ row }) => {
        const meta = STATUS_META[recordStatusKey(row.original)] ?? {
          label: '处理中',
          tone: 'info' as const,
        };
        return <StatusTag label={meta.label} tone={meta.tone} />;
      },
    },
    {
      id: 'node',
      header: '当前进度',
      cell: ({ row }) => {
        const item = row.original;
        const statusKey = recordStatusKey(item);
        return (
          <span className="text-xs text-ink-2">
            {item.flowSummary?.currentNodeName ??
              (statusKey === 'approved'
                ? '审批已完成'
                : statusKey === 'draft'
                  ? '待提交'
                  : statusKey === 'withdrawn'
                    ? '已撤回'
                    : '处理中')}
          </span>
        );
      },
    },
    {
      id: 'createdAt',
      header: '提交时间',
      cell: ({ row }) => (
        <span className="num text-xs text-ink-3">
          {(row.original.createdAt ?? '').slice(0, 16).replace('T', ' ') || '—'}
        </span>
      ),
    },
    {
      id: 'action',
      header: '操作',
      cell: ({ row }) => (
        <Button variant="ghost" size="sm" onClick={() => setSelectedRecordId(row.original.id)}>
          查看进度
        </Button>
      ),
    },
  ];

  const detail = detailQuery.data;
  const detailStatus = detail ? recordStatusKey(detail) : '';
  const detailStatusMeta = STATUS_META[detailStatus] ?? { label: '处理中', tone: 'info' as const };
  const withdrawInstanceId = detail?.flowSummary?.instanceId;
  const canWithdraw = Boolean(detail && detailStatus === 'running' && withdrawInstanceId);

  return (
    <div className="space-y-5">
      <PageHeader
        title="我的申请"
        description="查看你提交的各类业务申请及当前审批进度；审批中的单据支持一键撤回。"
        actions={
          <Button
            onClick={() =>
              navigate(
                activeCode
                  ? `/workspace/apply?object=${encodeURIComponent(activeCode)}`
                  : '/workspace/apply',
              )
            }
          >
            <Plus className="h-4 w-4" /> 发起新申请
          </Button>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {objects.map((obj) => (
            <button
              key={obj.code}
              type="button"
              onClick={() => {
                setSelectedRecordId(null);
                const next = new URLSearchParams(searchParams);
                next.set('object', obj.code);
                setSearchParams(next, { replace: true });
              }}
              className={cn(
                'rounded-full border px-3 py-1 text-xs font-medium transition',
                activeCode === obj.code
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-line bg-surface text-ink-2 hover:border-primary/40 hover:text-ink',
              )}
            >
              {obj.name}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="按单号或事由搜索…"
            className="pl-9"
          />
        </div>
      </div>

      <DataTable
        columns={columns}
        data={recordsQuery.data?.items ?? []}
        rowKey={(row) => row.id}
        loading={objectsQuery.isLoading || recordsQuery.isLoading}
        emptyTitle="还没有提交过此类申请"
        emptyDescription="点击右上角「发起新申请」或打开右上角智能体助手，即可快速提交。"
      />

      <FormDrawer
        open={Boolean(selectedRecordId)}
        title={detail?.title ?? '申请详情与审批进度'}
        description={detail?.serialNo ? `单号：${detail.serialNo}` : undefined}
        width="lg"
        onClose={() => setSelectedRecordId(null)}
        footer={
          <div className="flex items-center justify-between gap-2">
            <div>
              {canWithdraw && withdrawInstanceId ? (
                <Button
                  variant="outline"
                  disabled={withdrawMutation.isPending}
                  onClick={() => withdrawMutation.mutate(withdrawInstanceId)}
                >
                  <RotateCcw className="h-4 w-4" />
                  {withdrawMutation.isPending ? '正在撤回…' : '撤回申请'}
                </Button>
              ) : null}
            </div>
            <Button variant="outline" onClick={() => setSelectedRecordId(null)}>
              关闭
            </Button>
          </div>
        }
      >
        {detailQuery.isLoading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-ink-2">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在加载申请详情…
          </div>
        ) : !detail ? (
          <p className="text-sm text-ink-3">未找到该申请记录。</p>
        ) : (
          <div className="space-y-5">
            <div className="rounded-control border border-line bg-muted/30 p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink-2">审批进度</span>
                <StatusTag label={detailStatusMeta.label} tone={detailStatusMeta.tone} />
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                <div className="flex items-center gap-1.5 text-success">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>1. 已提交申请</span>
                </div>
                <div
                  className={cn(
                    'flex items-center gap-1.5',
                    detailStatus === 'running'
                      ? 'font-medium text-primary'
                      : detailStatus === 'approved' || detailStatus === 'completed'
                        ? 'text-success'
                        : detailStatus === 'rejected'
                          ? 'text-danger'
                          : 'text-ink-3',
                  )}
                >
                  {detailStatus === 'rejected' ? (
                    <XCircle className="h-4 w-4 shrink-0" />
                  ) : (
                    <Clock3 className="h-4 w-4 shrink-0" />
                  )}
                  <span className="truncate">
                    2. {detail.flowSummary?.currentNodeName ?? '审批处理中'}
                  </span>
                </div>
                <div
                  className={cn(
                    'flex items-center gap-1.5',
                    detailStatus === 'approved' || detailStatus === 'completed'
                      ? 'font-medium text-success'
                      : 'text-ink-3',
                  )}
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>3. 审批完成</span>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-ink">填写内容</h3>
              <dl className="divide-y divide-line rounded-control border border-line bg-surface">
                {Object.entries(detail.data ?? {}).map(([key, val]) => (
                  <div key={key} className="grid grid-cols-[120px_1fr] gap-3 px-3 py-2 text-sm">
                    <dt className="text-ink-3">{fieldLabelMap.get(key) ?? key}</dt>
                    <dd className="text-ink">{formatCellValue(val)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        )}
      </FormDrawer>
    </div>
  );
}
