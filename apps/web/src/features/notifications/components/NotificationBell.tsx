import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { queryKeys } from '@/lib/query';
import { notificationsApi, type NotificationCategory, type NotificationItem } from '../api';

const CATEGORY_LABEL: Record<NotificationCategory, string> = {
  todo: '待办',
  flow: '审批',
  record: '记录',
  guide: '指引',
  system: '系统',
};

function notificationBody(item: NotificationItem): string {
  const body = item.card?.body;
  return typeof body === 'string' ? body : '';
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const unread = useQuery({
    queryKey: queryKeys.notifications.unread,
    queryFn: notificationsApi.unreadCount,
    staleTime: 15_000,
  });
  const list = useQuery({
    queryKey: queryKeys.notifications.list({ page: 1, pageSize: 10 }),
    queryFn: () => notificationsApi.list({ page: 1, pageSize: 10 }),
    enabled: open,
    staleTime: 5_000,
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
    void queryClient.invalidateQueries({ queryKey: queryKeys.tasks() });
  };
  const markRead = useMutation({
    mutationFn: notificationsApi.markRead,
    onSuccess: refresh,
  });
  const readAll = useMutation({
    mutationFn: notificationsApi.readAll,
    onSuccess: refresh,
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const count = unread.data?.unread ?? 0;
  const items = list.data?.items ?? [];

  return (
    <div className="relative" ref={containerRef}>
      <Button
        variant="ghost"
        size="sm"
        className="relative h-8 w-8 rounded-lg px-0 text-ink-2 hover:text-ink"
        aria-label={`通知中心${count > 0 ? `（${count} 条未读）` : ''}`}
        onClick={() => setOpen((value) => !value)}
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        {count > 0 ? (
          <span
            data-testid="notification-unread-badge"
            className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-medium leading-none text-primary-foreground dark:bg-danger dark:text-white"
          >
            {count > 99 ? '99+' : count}
          </span>
        ) : null}
      </Button>
      {open ? (
        <div
          data-testid="notification-panel"
          className="absolute right-0 top-10 z-40 w-[340px] overflow-hidden rounded-card border border-line bg-white/[0.92] shadow-xl backdrop-blur-2xl dark:bg-surface dark:backdrop-blur-none"
        >
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <div>
              <p className="text-sm font-medium text-ink">通知中心</p>
              <p className="text-[11px] text-ink-3">
                未读 {unread.data?.unread ?? 0} 条 · 待办 {unread.data?.todo ?? 0} 条
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              disabled={count === 0 || readAll.isPending}
              onClick={() => readAll.mutate()}
            >
              <CheckCheck className="h-3.5 w-3.5" /> 全部已读
            </Button>
          </div>
          <div className="max-h-[360px] overflow-y-auto">
            {list.isLoading ? (
              <p className="px-3 py-6 text-center text-xs text-ink-3">正在加载通知…</p>
            ) : items.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-ink-3">暂无通知</p>
            ) : (
              items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="flex w-full items-start gap-2 border-b border-line/60 px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-muted"
                  onClick={() => {
                    if (!item.isRead) markRead.mutate(item.id);
                  }}
                >
                  <span
                    className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                      item.isRead ? 'bg-transparent' : 'bg-danger'
                    }`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-ink">{item.title}</span>
                      <span className="shrink-0 text-[10px] text-ink-3">
                        {formatTime(item.createdAt)}
                      </span>
                    </span>
                    {notificationBody(item) ? (
                      <span className="mt-0.5 line-clamp-2 block text-xs leading-5 text-ink-2">
                        {notificationBody(item)}
                      </span>
                    ) : null}
                    <span className="mt-1 inline-block rounded bg-muted px-1.5 py-0.5 text-[10px] text-ink-3">
                      {CATEGORY_LABEL[item.category] ?? item.category}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}