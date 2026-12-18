import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BellRing, CheckCheck, Download, Megaphone, Pin } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { collabApi } from '@/features/collab/api';
import { orgApi } from '@/features/org/api';
import { downloadFile } from '@/lib/http';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

const inputClass =
  'w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-slate-400';

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

export default function AnnouncementsPage() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user) as
    | { permissions?: string[]; isConfigAdmin?: boolean }
    | null;
  const canManage = Boolean(
    user?.isConfigAdmin || user?.permissions?.includes('collab:announcement:manage'),
  );

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [pinned, setPinned] = useState(false);
  const [targetAll, setTargetAll] = useState(true);
  const [targetOrgIds, setTargetOrgIds] = useState<string[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [receiptsId, setReceiptsId] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: queryKeys.collab.announcements({ pageSize: 50 }),
    queryFn: () => collabApi.announcements({ pageSize: 50 }),
  });
  const orgQuery = useQuery({ queryKey: queryKeys.org.units, queryFn: orgApi.units });
  const receiptsQuery = useQuery({
    queryKey: queryKeys.collab.announcementReceipts(receiptsId ?? ''),
    queryFn: () => collabApi.announcementReceipts(receiptsId!),
    enabled: Boolean(receiptsId),
  });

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
    onSuccess: (result) => toast.success(`已向 ${result.reminded} 位未读成员发送催阅通知`),
    onError: (error: Error) => toast.error(error.message),
  });

  const exportMutation = useMutation({
    mutationFn: (id: string) => downloadFile(collabApi.exportUnreadUrl(id), '公告未读名单.xlsx'),
    onError: (error: Error) => toast.error(error.message),
  });

  const toggleOrg = (id: string) => {
    setTargetOrgIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="公告"
        description="按部门定向发布公告，支持阅读确认回执、未读名单导出与一键催阅。"
      />

      {canManage && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Megaphone className="h-4 w-4" /> 发布公告
            </CardTitle>
            <CardDescription>选择面向全员或指定部门发布，发布后自动生成收件人回执。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <input
              className={inputClass}
              placeholder="公告标题"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <textarea
              className={`${inputClass} min-h-[100px]`}
              placeholder="公告正文"
              value={content}
              onChange={(event) => setContent(event.target.value)}
            />
            <div className="flex flex-wrap items-center gap-4 text-sm text-ink-2">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
                置顶
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={targetAll} onChange={(e) => setTargetAll(e.target.checked)} />
                全员可见
              </label>
            </div>
            {!targetAll && (
              <div className="grid gap-2 rounded-control border border-line p-3 sm:grid-cols-2 lg:grid-cols-3">
                {(orgQuery.data ?? []).map((unit) => (
                  <label key={unit.id} className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={targetOrgIds.includes(unit.id)}
                      onChange={() => toggleOrg(unit.id)}
                    />
                    {unit.name}
                  </label>
                ))}
                {(orgQuery.data ?? []).length === 0 && (
                  <p className="text-xs text-ink-3">暂无可用部门数据</p>
                )}
              </div>
            )}
            <Button
              disabled={createMutation.isPending || !title.trim() || !content.trim() || (!targetAll && targetOrgIds.length === 0)}
              onClick={() => createMutation.mutate()}
            >
              发布公告
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="space-y-3">
        {(listQuery.data?.items ?? []).map((item) => (
          <Card key={item.id}>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  {item.pinned && <Pin className="h-4 w-4 text-amber-500" />}
                  {item.title}
                </CardTitle>
                <span className="text-xs text-ink-3">
                  {item.publisherName ?? '系统'} · {formatTime(item.publishedAt)}
                </span>
              </div>
              <CardDescription>
                已读 {item.readCount} / 应收 {item.recipientCount} 人 · 未读 {item.unreadCount} 人
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <p
                className={`whitespace-pre-wrap text-sm text-ink-2 ${expandedId === item.id ? '' : 'line-clamp-3'}`}
              >
                {item.content}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => setExpandedId(expandedId === item.id ? null : item.id)}>
                  {expandedId === item.id ? '收起' : '展开全文'}
                </Button>
                {item.isRead ? (
                  <span className="inline-flex items-center gap-1 text-xs text-emerald-600">
                    <CheckCheck className="h-4 w-4" /> 已读 {formatTime(item.readAt)}
                  </span>
                ) : (
                  <Button size="sm" onClick={() => readMutation.mutate(item.id)} disabled={readMutation.isPending}>
                    确认已读
                  </Button>
                )}
                {canManage && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => setReceiptsId(receiptsId === item.id ? null : item.id)}>
                      查看回执
                    </Button>
                    <Button size="sm" variant="ghost" disabled={remindMutation.isPending} onClick={() => remindMutation.mutate(item.id)}>
                      <BellRing className="mr-1 h-3.5 w-3.5" /> 一键催阅
                    </Button>
                    <Button size="sm" variant="ghost" disabled={exportMutation.isPending} onClick={() => exportMutation.mutate(item.id)}>
                      <Download className="mr-1 h-3.5 w-3.5" /> 导出未读
                    </Button>
                  </>
                )}
              </div>
              {receiptsId === item.id && receiptsQuery.data && (
                <div className="grid gap-3 rounded-control border border-line bg-muted p-3 sm:grid-cols-2">
                  <div>
                    <p className="mb-1 text-xs font-medium text-ink-2">已读（{receiptsQuery.data.readCount}）</p>
                    <div className="space-y-1 text-xs text-ink-2">
                      {receiptsQuery.data.read.map((row) => (
                        <p key={row.userId}>
                          {row.name}（{row.username}） · {formatTime(row.readAt)}
                        </p>
                      ))}
                      {receiptsQuery.data.read.length === 0 && <p className="text-ink-3">暂无</p>}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1 text-xs font-medium text-ink-2">未读（{receiptsQuery.data.unreadCount}）</p>
                    <div className="space-y-1 text-xs text-ink-2">
                      {receiptsQuery.data.unread.map((row) => (
                        <p key={row.userId}>
                          {row.name}（{row.username}）
                        </p>
                      ))}
                      {receiptsQuery.data.unread.length === 0 && <p className="text-ink-3">暂无</p>}
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        ))}
        {!listQuery.isLoading && (listQuery.data?.items ?? []).length === 0 && (
          <p className="text-sm text-ink-3">暂无公告</p>
        )}
      </div>
    </div>
  );
}