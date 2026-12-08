import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { FullPageLoading } from '@/app/pages/FullPageLoading';
import { useSessionStore } from '@/stores/session';

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const status = useSessionStore((state) => state.status);
  const mustChangePassword = useSessionStore((state) => state.user?.mustChangePassword);
  const location = useLocation();

  if (status === 'idle' || status === 'loading') {
    return <FullPageLoading label="正在恢复登录状态" />;
  }

  if (status === 'anonymous') {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  if (mustChangePassword && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />;
  }

  return children;
}
