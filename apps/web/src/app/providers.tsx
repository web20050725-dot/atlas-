import { useEffect, useRef, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { fetchCurrentUser } from '@/features/auth/hooks';
import { queryClient } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

/** 只在首个渲染周期恢复一次会话；失败按匿名处理，交给路由守卫。 */
function SessionBootstrap() {
  const status = useSessionStore((state) => state.status);
  const setLoading = useSessionStore((state) => state.setLoading);
  const setSession = useSessionStore((state) => state.setSession);
  const clearSession = useSessionStore((state) => state.clearSession);
  const bootstrapped = useRef(false);

  useEffect(() => {
    if (bootstrapped.current || status !== 'idle') {
      return;
    }
    bootstrapped.current = true;
    setLoading();
    void fetchCurrentUser()
      .then((user) => {
        setSession(user);
      })
      .catch(() => {
        clearSession();
      });
  }, [clearSession, setLoading, setSession, status]);

  return null;
}

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionBootstrap />
      {children}
      <Toaster richColors position="top-center" closeButton />
    </QueryClientProvider>
  );
}
