import type { ModuleConfig } from '@/config/modules';

/** 超级管理员 `*` 直接放行；其余只做权限码精确匹配。 */
export function hasPermission(permissions: readonly string[], code: string): boolean {
  return permissions.includes('*') || permissions.includes(code);
}

export function hasAnyPermission(
  permissions: readonly string[],
  codes: readonly string[],
): boolean {
  return codes.some((code) => hasPermission(permissions, code));
}

/** 按权限过滤模块与菜单，空模块不展示。 */
export function filterModules(
  modules: readonly ModuleConfig[],
  permissions: readonly string[],
): ModuleConfig[] {
  return modules
    .map((module) => ({
      ...module,
      children: module.children.filter((item) => hasPermission(permissions, item.permission)),
    }))
    .filter((module) => module.children.length > 0);
}

/** 返回当前用户第一个有权访问的菜单路径，供根路径跳转。 */
export function firstAuthorizedPath(
  modules: readonly ModuleConfig[],
  permissions: readonly string[],
): string | null {
  for (const module of modules) {
    for (const item of module.children) {
      if (hasPermission(permissions, item.permission)) {
        return item.path;
      }
    }
  }
  return null;
}
