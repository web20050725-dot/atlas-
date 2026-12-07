import { Navigate } from 'react-router-dom';
import { MODULES } from '@/config/modules';
import { firstAuthorizedPath } from '@/lib/permission';
import { useSessionStore } from '@/stores/session';

export function DefaultAuthorizedRedirect() {
  const user = useSessionStore((state) => state.user);
  const path = firstAuthorizedPath(MODULES, user?.permissions ?? []);

  return path ? <Navigate to={path} replace /> : <Navigate to="/403" replace />;
}
