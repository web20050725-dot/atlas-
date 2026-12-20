import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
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

function notificationTargetPath(item: NotificationItem): string | null {
  const rawLink = typeof item.card?.link === 'string' ? item.card.link : '';
  if (rawLink.startsWith('/')) return rawLink;
  switch (item.category) {
    case 'todo':
    case 'flow':
      return '/flow/tasks';
    case 'record':
      return '/workspace/applications';
    case 'guide':
      return '/studio/chat';
    case 'system':
      return '/system/ops';
    default:
      return null;
  }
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
  const navigate = useNavigate();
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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const count = unread.data?.unread ?? 0;
  const items = list.data?.items ?? [];

  return (
    <div className="relative" ref={containerRef}>
      <Button
        variant="ghost"
        size="sm"
        className="relative h-8 w-8 rounded-[8px] px-0 text-ink-2 hover:text-ink"
        aria-label={`通知中心${count > 0 ? `（${count} 条未读）` : ''}`}
        onClick={() => setOpen((value) => !value)}
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        {count > 0 ? (
          <span
            data-testid="notification-unread-badge"
            className="num absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[11px] font-medium leading-none text-primary-foreground dark:bg-danger dark:text-white"
          >
            {count > 99 ? '99+' : count}
          </span>
        ) : null}
      </Button>
      {open ? (
        <div
          data-testid="notification-panel"
          className="absolute right-0 top-10 z-40 w-[356px] max-w-[calc(100vw-24px)] overflow-hidden rounded-[14px] border border-line bg-white/95 shadow-xl backdrop-blur-2xl dark:bg-surface dark:backdrop-blur-none"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <div>
              <p className="text-[15px] font-semibold leading-5 text-ink">通知中心</p>
              <p className="mt-0.5 text-xs text-ink-2">
                未读 <span className="num">{unread.data?.unread ?? 0}</span> 条 · 待办{' '}
                <span className="num">{unread.data?.todo ?? 0}</span> 条
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1 px-2.5 text-xs"
              disabled={count === 0 || readAll.isPending}
              onClick={() => readAll.mutate()}
            >
              <CheckCheck className="h-3.5 w-3.5" /> 全部已读
            </Button>
          </div>
          <div className="max-h-[380px] overflow-y-auto">
            {list.isLoading ? (
              <p className="px-4 py-6 text-center text-xs text-ink-3">正在加载通知…</p>
            ) : items.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-ink-3">暂无通知</p>
            ) : (
              items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="flex w-full items-start gap-2.5 border-b border-line/60 px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-muted/70"
                  onClick={() => {
                    if (!item.isRead) markRead.mutate(item.id);
                    const target = notificationTargetPath(item);
                    setOpen(false);
                    if (target) navigate(target);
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
                      <span className="num shrink-0 text-xs text-ink-3">
                        {formatTime(item.createdAt)}
                      </span>
                    </span>
                    {notificationBody(item) ? (
                      <span className="mt-1 line-clamp-2 block text-[13px] leading-5 text-ink-2">
                        {notificationBody(item)}
                      </span>
                    ) : null}
                    <span className="mt-1.5 inline-block whitespace-nowrap rounded-[6px] bg-muted px-2 py-0.5 text-xs text-ink-2">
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
