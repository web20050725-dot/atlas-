import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useSessionStore } from '@/stores/session';
import { applyRealtimeEvent, buildRealtimeUrl } from './realtime';

const EVENT_NAMES = ['connected', 'notification.created', 'unread.updated', 'config.version'] as const;

/** 登录后在 AppLayout 建立一次 SSE 连接，自动重连由 EventSource 负责。 */
export function useRealtimeEvents(enabled: boolean): void {
  const queryClient = useQueryClient();
  const userId = useSessionStore((state) => state.user?.id);
  const setSession = useSessionStore((state) => state.setSession);

  useEffect(() => {
    if (!enabled || !userId) return;
    const url = buildRealtimeUrl();
    if (!url || typeof EventSource === 'undefined') return;
    const source = new EventSource(url, { withCredentials: true });
    const listeners = EVENT_NAMES.map((eventName) => {
      const handler = (event: MessageEvent<string>) => {
        try {
          const payload = JSON.parse(event.data) as unknown;
          applyRealtimeEvent(queryClient, eventName, payload, (version) => {
            const current = useSessionStore.getState().user;
            if (current && current.configVersion !== version) {
              setSession({ ...current, configVersion: version });
            }
          });
        } catch {
          // 忽略无法解析的心跳/调试事件
        }
      };
      source.addEventListener(eventName, handler as EventListener);
      return { eventName, handler };
    });
    return () => {
      for (const { eventName, handler } of listeners) {
        source.removeEventListener(eventName, handler as EventListener);
      }
      source.close();
    };
  }, [enabled, queryClient, setSession, userId]);
}