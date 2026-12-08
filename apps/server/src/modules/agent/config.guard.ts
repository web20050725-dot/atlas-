import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { AuthContext } from '../auth/auth.types';

export function isConfigAdmin(auth: AuthContext): boolean {
  return auth.currentUser.isConfigAdmin || auth.currentUser.permissions.includes('*');
}

export function assertConfigAdmin(auth: AuthContext): void {
  if (!isConfigAdmin(auth)) {
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅配置管理员可使用配置智能体', 403);
  }
}
