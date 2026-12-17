import { create } from 'zustand';

export const GUEST_VISITOR_STORAGE_KEY = 'atlas.guest.visitor';
export const AGENT_CLIENT_STORAGE_KEYS = [
  GUEST_VISITOR_STORAGE_KEY,
  'atlas.agent.focus',
  'atlas.agent.floating.dismissed',
] as const;

interface AgentClientState {
  activeConversationId: string | null;
  setActiveConversationId: (id: string | null) => void;
  reset: () => void;
}

/** WP-29：客户端智能体会话态；退出登录时与 Query 缓存、凭证一起立即销毁。 */
export const useAgentClientStore = create<AgentClientState>((set) => ({
  activeConversationId: null,
  setActiveConversationId: (id) => set({ activeConversationId: id }),
  reset: () => set({ activeConversationId: null }),
}));

export function clearAgentSessionStorage(): void {
  try {
    for (const key of AGENT_CLIENT_STORAGE_KEYS) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // 无 sessionStorage 环境（SSR/测试）忽略。
  }
}

export function resetAgentClientState(): void {
  clearAgentSessionStorage();
  useAgentClientStore.getState().reset();
}

/** 访客公开页的匿名标识：仅保存在 sessionStorage，退出登录/关闭标签即清理。 */
export function getGuestVisitorId(): string {
  try {
    const existing = window.sessionStorage.getItem(GUEST_VISITOR_STORAGE_KEY);
    if (existing) return existing;
    const next =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `visitor-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(GUEST_VISITOR_STORAGE_KEY, next);
    return next;
  } catch {
    return `visitor-${Date.now()}`;
  }
}