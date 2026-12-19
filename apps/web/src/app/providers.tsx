import { useEffect, useRef, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { fetchCurrentUser } from '@/features/auth/hooks';
import { queryClient } from '@/lib/query';
import { useSessionStore } from '@/stores/session';
import { useUiStore } from '@/stores/ui';

/** 将当前浅/深色主题同步到 html.dark 与浏览器 theme-color，保证全站双主题一致。 */
function ThemeSync() {
  const theme = useUiStore((state) => state.theme);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#141517' : '#3370FF');
    }
  }, [theme]);

  return null;
}

/** 只在首个渲染周期恢复一次会话；失败按匿名处理，交给路由守卫。 */
function SessionBootstrap() {
  const status = useSessionStore((state) => state.status);
  const setLoading = useSessionStore((state) => state.setLoading);
  const setSession = useSessionStore((state) => state.setSession);
  const clearSession = useSessionStore((state) => state.clearSession);
  const bootstrapped = useRef(false);
  const user = useSessionStore((state) => state.user);
  const lastConfigVersion = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!user) return;
    if (
      lastConfigVersion.current !== undefined &&
      lastConfigVersion.current !== user.configVersion
    ) {
      void queryClient.invalidateQueries({ queryKey: ['config'] });
    }
    lastConfigVersion.current = user.configVersion;
  }, [user]);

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

export function AppProviders({ children }: { children?: ReactNode }) {
  const theme = useUiStore((state) => state.theme);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeSync />
      <SessionBootstrap />
      {children}
      <Toaster richColors theme={theme} position="top-center" closeButton />
    </QueryClientProvider>
  );
}
