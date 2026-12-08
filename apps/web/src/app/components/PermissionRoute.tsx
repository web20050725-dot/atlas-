import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useSessionStore } from '@/stores/session';

/** 路由级权限守卫：直接输入 URL 与点击菜单走同一权限码。 */
export function PermissionRoute({
  permission,
  children,
}: {
  permission: string;
  children: ReactNode;
}) {
  const allowed = useSessionStore((state) => state.hasPermission(permission));
  return allowed ? children : <Navigate to="/403" replace />;
}
