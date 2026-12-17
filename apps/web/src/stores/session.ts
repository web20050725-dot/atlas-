import { create } from 'zustand';
import type { CurrentUser } from '@atlas/shared-types';
import { hasPermission } from '@/lib/permission';
import { resetAgentClientState } from '@/stores/agent';

export type SessionStatus = 'idle' | 'loading' | 'authenticated' | 'anonymous';

interface SessionState {
  user: CurrentUser | null;
  status: SessionStatus;
  setLoading: () => void;
  setSession: (user: CurrentUser) => void;
  clearSession: () => void;
  hasPermission: (code: string) => boolean;
}

export const useSessionStore = create<SessionState>((set, get) => ({
  user: null,
  status: 'idle',
  setLoading: () => set({ status: 'loading' }),
  setSession: (user) => set({ user, status: 'authenticated' }),
  clearSession: () => {
    resetAgentClientState();
    set({ user: null, status: 'anonymous' });
  },
  hasPermission: (code) => {
    const user = get().user;
    return user ? hasPermission(user.permissions, code) : false;
  },
}));
