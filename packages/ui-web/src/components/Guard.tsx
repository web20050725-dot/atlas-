import type { ReactNode } from 'react';

export interface GuardProps {
  allow: boolean;
  children: ReactNode;
  fallback?: ReactNode;
}

/**
 * 权限守卫。权限判断逻辑由调用方注入，组件库不读取应用全局 Store，
 * 避免把 Web 壳层的会话实现绑进可复用包。
 */
export function Guard({ allow, children, fallback = null }: GuardProps) {
  return allow ? <>{children}</> : <>{fallback}</>;
}
