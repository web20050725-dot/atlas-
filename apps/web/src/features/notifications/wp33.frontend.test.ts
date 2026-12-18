import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/query';
import { applyRealtimeEvent, buildRealtimeUrl } from './realtime';

describe('WP-33 前端实时刷新（NOT-ENH-T01）', () => {
  it('根据 API 基址生成 SSE 地址，Mock 模式不建立连接', () => {
    expect(buildRealtimeUrl('/api/v1', false)).toBe('/api/v1/notifications/stream');
    expect(buildRealtimeUrl('https://atlas.example.com/api/v1/', false)).toBe(
      'https://atlas.example.com/api/v1/notifications/stream',
    );
    expect(buildRealtimeUrl('/api/v1', true)).toBeNull();
  });

  it('unread.updated 同步未读缓存并刷新通知与待办查询', async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.notifications.unread, { unread: 0, todo: 0 });
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
    applyRealtimeEvent(client, 'unread.updated', { unread: 4, todo: 2 });
    expect(client.getQueryData(queryKeys.notifications.unread)).toEqual({ unread: 4, todo: 2 });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.notifications.all });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.tasks() });
    await client.cancelQueries();
  });

  it('notification.created 更新未读数，config.version 写回版本并使全部查询失效', () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
    applyRealtimeEvent(client, 'notification.created', {
      notification: { id: 'n1', title: '待审批' },
      unread: 1,
      todo: 1,
    });
    expect(client.getQueryData(queryKeys.notifications.unread)).toEqual({ unread: 1, todo: 1 });

    const onVersion = vi.fn();
    invalidate.mockClear();
    applyRealtimeEvent(client, 'config.version', { version: 12, changesetId: 'cs-12' }, onVersion);
    expect(onVersion).toHaveBeenCalledWith(12);
    expect(invalidate).toHaveBeenCalledWith();
  });
});