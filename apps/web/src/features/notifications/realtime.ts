import type { QueryClient } from '@tanstack/react-query';
import { env } from '@/config/env';
import { queryKeys } from '@/lib/query';

export type RealtimeEventName =
  | 'connected'
  | 'notification.created'
  | 'unread.updated'
  | 'config.version';

function asSummary(data: unknown): { unread: number; todo: number } | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  if (typeof record.unread !== 'number' || typeof record.todo !== 'number') return null;
  return { unread: record.unread, todo: record.todo };
}

export function buildRealtimeUrl(base = env.apiBaseUrl, useMock = env.useMock): string | null {
  if (useMock) return null;
  return `${base.replace(/\/$/, '')}/notifications/stream`;
}

/**
 * 将 SSE 事件映射为前端缓存更新：
 * - unread.updated / notification.created：更新未读红点并刷新通知列表与待办查询；
 * - config.version：写回会话 configVersion 并使全部查询失效以重新拉取配置。
 */
export function applyRealtimeEvent(
  queryClient: QueryClient,
  event: string,
  data: unknown,
  onConfigVersion?: (version: number) => void,
): void {
  if (event === 'connected' || event === 'unread.updated' || event === 'notification.created') {
    const summary = asSummary(data);
    if (summary) {
      queryClient.setQueryData(queryKeys.notifications.unread, summary);
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
    void queryClient.invalidateQueries({ queryKey: queryKeys.tasks() });
    return;
  }
  if (event === 'config.version') {
    const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    const version = typeof record?.version === 'number' ? record.version : null;
    if (version !== null) onConfigVersion?.(version);
    void queryClient.invalidateQueries();
  }
}