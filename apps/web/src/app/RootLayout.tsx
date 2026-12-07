import { useEffect, type ReactNode } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AppLayout } from '@/app/layout/AppLayout';
import { setUnauthorizedHandler } from '@/lib/http';
import { useSessionStore } from '@/stores/session';

/**
 * 已登录区域的壳层。
 * 401 统一在这里收口：清空会话与 Query 缓存后跳登录，页面不各自处理。
 */
export function RootLayout({ children }: { children?: ReactNode }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const clearSession = useSessionStore((state) => state.clearSession);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearSession();
      queryClient.clear();
      toast.error('登录已失效，请重新登录');
      navigate('/login', { replace: true });
    });

    return () => {
      setUnauthorizedHandler(null);
    };
  }, [clearSession, navigate, queryClient]);

  return <AppLayout>{children ?? <Outlet />}</AppLayout>;
}
