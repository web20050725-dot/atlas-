import { AppException, ERROR_CODES, type CurrentUser } from '@atlas/shared-types';

/** 功能权限判断：配置管理员与 `*` 通配符绕过细粒度权限码，但仍写审计。 */
export function hasPermission(
  user: Pick<CurrentUser, 'isConfigAdmin' | 'permissions'>,
  code: string,
): boolean {
  return user.isConfigAdmin || user.permissions.includes('*') || user.permissions.includes(code);
}

export function assertPermission(
  user: Pick<CurrentUser, 'isConfigAdmin' | 'permissions'>,
  code: string,
): void {
  if (!hasPermission(user, code)) {
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, `缺少功能权限：${code}`, 403, {
      permission: code,
    });
  }
}

export function isSuperAdmin(user: Pick<CurrentUser, 'dataScope'>): boolean {
  return user.dataScope === 'all';
}
