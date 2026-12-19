import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BellRing, CheckCheck, Download, Pin, Plus } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  DataTable,
  FilterBar,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  StatusTag,
  Switch,
  Textarea,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
} from '@atlas/ui-web';
import { collabApi, type AnnouncementItem } from '@/features/collab/api';
import { orgApi } from '@/features/org/api';
import { downloadFile } from '@/lib/http';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

const FILTER_FIELDS: FilterField[] = [
  { key: 'keyword', label: '关键词', placeholder: '搜索公告标题或正文…' },
  {
    key: 'readState',
    label: '阅读状态',
    type: 'select',
    options: [
      { value: 'unread', label: '仅看未读' },
      { value: 'read', label: '仅看已读' },
      { value: 'pinned', label: '仅看置顶' },
    ],
  },
];

export default function AnnouncementsPage() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user) as
    | { permissions?: string[]; isConfigAdmin?: boolean }
    | null;
  const canManage = Boolean(
    user?.isConfigAdmin || user?.permissions?.includes('collab:announcement:manage'),
  );

  /* 筛选状态 */
  const [filters, setFilters] = useState<FilterValues>({ keyword: '', readState: '' });

  /* 发布抽屉状态 */
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [pinned, setPinned] = useState(false);
  const [targetAll, setTargetAll] = useState(true);
  const [targetOrgIds, setTargetOrgIds] = useState<string[]>([]);

  /* 详情与回执抽屉 */
  const [activeId, setActiveId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<'content' | 'receipts'>('content');
  const [remindConfirmId, setRemindConfirmId] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: queryKeys.collab.announcements({ pageSize: 50 }),
    queryFn: () => collabApi.announcements({ pageSize: 50 }),
  });
  const orgQuery = useQuery({ queryKey: queryKeys.org.units, queryFn: orgApi.units });
  const receiptsQuery = useQuery({
    queryKey: queryKeys.collab.announcementReceipts(activeId ?? ''),
    queryFn: () => collabApi.announcementReceipts(activeId ?? ''),
    enabled: Boolean(activeId) && canManage && drawerTab === 'receipts',
  });

  const activeItem = useMemo(
    () => (listQuery.data?.items ?? []).find((item) => item.id === activeId) ?? null,
    [listQuery.data, activeId],
  );

  const filteredItems = useMemo(() => {
    const kw = (filters.keyword ?? '').trim().toLowerCase();
    return (listQuery.data?.items ?? []).filter((item) => {
      if (filters.readState === 'unread' && item.isRead) return false;
      if (filters.readState === 'read' && !item.isRead) return false;
      if (filters.readState === 'pinned' && !item.pinned) return false;
      if (kw && !item.title.toLowerCase().includes(kw) && !item.content.toLowerCase().includes(kw)) {
        return false;
      }
      return true;
    });
  }, [listQuery.data, filters]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.collab.all });
  };

  const createMutation = useMutation({
    mutationFn: () =>
      collabApi.createAnnouncement({
        title: title.trim(),
        content: content.trim(),
        pinned,
        targetAll,
        targetOrgIds: targetAll ? [] : targetOrgIds,
      }),
    onSuccess: () => {
      toast.success('公告已发布');
      setCreateOpen(false);
      setTitle('');
      setContent('');
      setPinned(false);
      setTargetAll(true);
      setTargetOrgIds([]);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const readMutation = useMutation({
    mutationFn: collabApi.readAnnouncement,
    onSuccess: (result) => {
      toast.success(result.alreadyRead ? '已确认过阅读' : '已标记阅读');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const remindMutation = useMutation({
    mutationFn: collabApi.remindAnnouncement,
    onSuccess: (result) => {
      toast.success(`已向 ${result.reminded} 位未读成员发送催阅通知`);
      setRemindConfirmId(null);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const exportMutation = useMutation({
    mutationFn: (id: string) => downloadFile(collabApi.exportUnreadUrl(id), '公告未读名单.xlsx'),
    onError: (error: Error) => toast.error(error.message),
  });

  const toggleOrg = (id: string) => {
    setTargetOrgIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const openDetail = (item: AnnouncementItem, tab: 'content' | 'receipts' = 'content') => {
    setActiveId(item.id);
    setDrawerTab(tab);
  };

  const columns: Array<DataTableColumn<AnnouncementItem>> = [
    {
      id: 'title',
      header: '公告标题',
      cell: ({ row }) => (
        <div className="min-w-[240px]">
          <div className="flex items-center gap-2">
            {row.original.pinned && (
              <StatusTag
                tone="warning"
                className="shrink-0"
                label={
                  <span className="inline-flex items-center gap-1">
                    <Pin className="h-3 w-3" /> 置顶
                  </span>
                }
              />
            )}
            <span className={`font-medium ${row.original.isRead ? 'text-ink-2' : 'text-ink'}`}>
              {row.original.title}
            </span>
          </div>
          <p className="mt-0.5 line-clamp-1 text-xs text-ink-3">{row.original.content.replace(/\s+/g, ' ')}</p>
        </div>
      ),
    },
    {
      id: 'publisher',
      header: '发布人',
      cell: ({ row }) => <span className="text-ink-2">{row.original.publisherName ?? '系统'}</span>,
    },
    {
      id: 'publishedAt',
      header: '发布时间',
      cell: ({ row }) => <span className="num text-xs text-ink-3">{formatTime(row.original.publishedAt)}</span>,
    },
    {
      id: 'receipt',
      header: '阅读进度',
      cell: ({ row }) => {
        const pct =
          row.original.recipientCount > 0
            ? Math.round((row.original.readCount / row.original.recipientCount) * 100)
            : 0;
        return (
          <div className="flex min-w-[130px] items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
            </div>
            <span className="num shrink-0 text-xs text-ink-2">
              {row.original.readCount}/{row.original.recipientCount}
            </span>
          </div>
        );
      },
    },
    {
      id: 'status',
      header: '我的状态',
      cell: ({ row }) => (
        <StatusTag
          tone={row.original.isRead ? 'success' : 'warning'}
          label={row.original.isRead ? '已读' : '未读'}
        />
      ),
    },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" onClick={() => openDetail(row.original, 'content')}>
            查看
          </Button>
          {!row.original.isRead && (
            <Button
              size="sm"
              variant="outline"
              disabled={readMutation.isPending}
              onClick={() => readMutation.mutate(row.original.id)}
            >
              确认已读
            </Button>
          )}
          {canManage && (
            <Button size="sm" variant="ghost" onClick={() => openDetail(row.original, 'receipts')}>
              回执
            </Button>
          )}
        </div>
      ),
    },
  ];

  const remindTarget = (listQuery.data?.items ?? []).find((item) => item.id === remindConfirmId);

  return (
    <div className="space-y-5">
      <PageHeader
        title="公告"
        description="按部门定向发布企业公告，支持阅读回执追踪、未读名单导出与一键催阅。"
        actions={
          canManage ? (
            <Button onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" /> 发布公告
            </Button>
          ) : undefined
        }
      />

      <FilterBar
        fields={FILTER_FIELDS}
        value={filters}
        onChange={setFilters}
        onReset={() => setFilters({ keyword: '', readState: '' })}
      />

      <DataTable
        columns={columns}
        data={filteredItems}
        rowKey={(row) => row.id}
        loading={listQuery.isLoading}
        onRowClick={(row) => openDetail(row, 'content')}
        emptyTitle="暂无公告"
        emptyDescription="当前筛选条件下暂无公告记录。"
      />

      {/* 发布公告抽屉 */}
      <FormDrawer
        open={createOpen}
        title="发布公告"
        description="面向全员或指定部门发布，发布后自动生成收件人阅读回执。"
        width="md"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              disabled={
                createMutation.isPending ||
                !title.trim() ||
                !content.trim() ||
                (!targetAll && targetOrgIds.length === 0)
              }
              onClick={() => createMutation.mutate()}
            >
              {createMutation.isPending ? '发布中…' : '确认发布'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="公告标题" required>
            <Input
              placeholder="输入简明清晰的公告标题"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </FormField>
          <FormField label="公告正文" required>
            <Textarea
              rows={8}
              placeholder="输入通知内容、执行时间与注意事项"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </FormField>
          <div className="space-y-3 rounded-xl border border-line bg-muted/45 p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[13px] font-medium text-ink">置顶展示</p>
                <p className="text-xs text-ink-3">开启后该公告固定排在列表最前</p>
              </div>
              <Switch checked={pinned} onChange={setPinned} />
            </div>
            <div className="flex items-center justify-between border-t border-line pt-3">
              <div>
                <p className="text-[13px] font-medium text-ink">全员可见</p>
                <p className="text-xs text-ink-3">关闭后可按组织部门定向发送</p>
              </div>
              <Switch checked={targetAll} onChange={setTargetAll} />
            </div>
          </div>

          {!targetAll && (
            <FormField label="定向发布部门" required hint="至少选择一个目标部门">
              <div className="flex flex-wrap gap-2 rounded-xl border border-line bg-surface p-3">
                {(orgQuery.data ?? []).map((unit) => {
                  const selected = targetOrgIds.includes(unit.id);
                  return (
                    <button
                      key={unit.id}
                      type="button"
                      onClick={() => toggleOrg(unit.id)}
                      className={`rounded-control border px-3 py-1.5 text-[13px] transition ${
                        selected
                          ? 'border-primary bg-primary/10 font-medium text-primary'
                          : 'border-line bg-surface text-ink-2 hover:bg-muted'
                      }`}
                    >
                      {unit.name}
                    </button>
                  );
                })}
                {(orgQuery.data ?? []).length === 0 && (
                  <p className="text-xs text-ink-3">暂无可选部门数据</p>
                )}
              </div>
            </FormField>
          )}
        </div>
      </FormDrawer>

      {/* 公告正文与阅读回执抽屉 */}
      <FormDrawer
        open={Boolean(activeItem)}
        title={activeItem?.title ?? '公告详情'}
        description={
          activeItem
            ? `${activeItem.publisherName ?? '系统'} · 发布于 ${formatTime(activeItem.publishedAt)}`
            : undefined
        }
        width="lg"
        onClose={() => setActiveId(null)}
        footer={
          activeItem ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {canManage && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={remindMutation.isPending || activeItem.unreadCount === 0}
                      onClick={() => setRemindConfirmId(activeItem.id)}
                    >
                      <BellRing className="h-3.5 w-3.5" /> 一键催阅（{activeItem.unreadCount}）
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={exportMutation.isPending}
                      onClick={() => exportMutation.mutate(activeItem.id)}
                    >
                      <Download className="h-3.5 w-3.5" /> 导出未读名单
                    </Button>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2">
                {activeItem.isRead ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
                    <CheckCheck className="h-4 w-4" /> 已于 {formatTime(activeItem.readAt)} 确认已读
                  </span>
                ) : (
                  <Button
                    disabled={readMutation.isPending}
                    onClick={() => readMutation.mutate(activeItem.id)}
                  >
                    确认已读
                  </Button>
                )}
              </div>
            </div>
          ) : undefined
        }
      >
        {activeItem && (
          <div className="space-y-4">
            {canManage && (
              <div className="inline-flex rounded-control border border-line bg-muted/60 p-0.5">
                <button
                  type="button"
                  onClick={() => setDrawerTab('content')}
                  className={`rounded-md px-3 py-1.5 text-[13px] font-medium transition ${
                    drawerTab === 'content' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
                  }`}
                >
                  公告正文
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerTab('receipts')}
                  className={`rounded-md px-3 py-1.5 text-[13px] font-medium transition ${
                    drawerTab === 'receipts' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
                  }`}
                >
                  阅读回执（{activeItem.readCount}/{activeItem.recipientCount}）
                </button>
              </div>
            )}

            {drawerTab === 'content' ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
                  {activeItem.pinned && <StatusTag tone="warning" label="置顶" />}
                  <StatusTag
                    tone={activeItem.targetAll ? 'info' : 'neutral'}
                    label={activeItem.targetAll ? '全员公告' : '定向部门公告'}
                  />
                  <span className="num">
                    已读 {activeItem.readCount} / 应收 {activeItem.recipientCount} · 未读 {activeItem.unreadCount}
                  </span>
                </div>
                <div className="whitespace-pre-wrap rounded-xl border border-line bg-surface p-5 text-sm leading-7 text-ink">
                  {activeItem.content}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-3">
                  <div className="rounded-xl border border-line bg-muted/45 p-3 text-center">
                    <p className="text-xs text-ink-3">应收人数</p>
                    <p className="num mt-1 text-lg font-semibold text-ink">
                      {receiptsQuery.data?.recipientCount ?? activeItem.recipientCount}
                    </p>
                  </div>
                  <div className="rounded-xl border border-line bg-muted/45 p-3 text-center">
                    <p className="text-xs text-ink-3">已确认阅读</p>
                    <p className="num mt-1 text-lg font-semibold text-success">
                      {receiptsQuery.data?.readCount ?? activeItem.readCount}
                    </p>
                  </div>
                  <div className="rounded-xl border border-line bg-muted/45 p-3 text-center">
                    <p className="text-xs text-ink-3">尚未阅读</p>
                    <p className="num mt-1 text-lg font-semibold text-warning">
                      {receiptsQuery.data?.unreadCount ?? activeItem.unreadCount}
                    </p>
                  </div>
                </div>

                {receiptsQuery.data && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2 rounded-xl border border-line bg-surface p-4">
                      <p className="text-[13px] font-semibold text-ink">
                        未读名单（<span className="num">{receiptsQuery.data.unread.length}</span>）
                      </p>
                      <div className="max-h-72 space-y-1.5 overflow-auto">
                        {receiptsQuery.data.unread.map((row) => (
                          <div
                            key={row.userId}
                            className="flex items-center justify-between rounded-control bg-muted/60 px-3 py-2 text-[13px]"
                          >
                            <span className="font-medium text-ink">{row.name}</span>
                            <span className="text-xs text-ink-3">{row.username}</span>
                          </div>
                        ))}
                        {receiptsQuery.data.unread.length === 0 && (
                          <p className="text-sm text-success">全员均已确认阅读</p>
                        )}
                      </div>
                    </div>
                    <div className="space-y-2 rounded-xl border border-line bg-surface p-4">
                      <p className="text-[13px] font-semibold text-ink">
                        已读名单（<span className="num">{receiptsQuery.data.read.length}</span>）
                      </p>
                      <div className="max-h-72 space-y-1.5 overflow-auto">
                        {receiptsQuery.data.read.map((row) => (
                          <div
                            key={row.userId}
                            className="flex items-center justify-between gap-2 rounded-control bg-muted/60 px-3 py-2 text-[13px]"
                          >
                            <span className="font-medium text-ink">{row.name}</span>
                            <span className="num text-xs text-ink-3">{formatTime(row.readAt)}</span>
                          </div>
                        ))}
                        {receiptsQuery.data.read.length === 0 && <p className="text-sm text-ink-3">暂无已读记录</p>}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </FormDrawer>

      {/* 一键催阅确认弹窗 */}
      <ConfirmDialog
        open={Boolean(remindConfirmId)}
        title="发送未读催阅通知"
        description={
          remindTarget
            ? `将向「${remindTarget.title}」的 ${remindTarget.unreadCount} 位未读成员发送站内与渠道催阅提醒，确认继续？`
            : '确认发送催阅通知？'
        }
        confirmLabel="确认催阅"
        loading={remindMutation.isPending}
        onClose={() => setRemindConfirmId(null)}
        onConfirm={() => {
          if (remindConfirmId) remindMutation.mutate(remindConfirmId);
        }}
      />
    </div>
  );
}
