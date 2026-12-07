import type { ReactNode } from 'react';
import { useSessionStore } from '@/stores/session';

interface GuardProps {
  code: string;
  children: ReactNode;
  fallback?: ReactNode;
}

/** 按钮/区块级权限守卫；后端仍必须做全量鉴权。 */
export function Guard({ code, children, fallback = null }: GuardProps) {
  const allowed = useSessionStore((state) => state.hasPermission(code));
  return allowed ? children : fallback;
}
