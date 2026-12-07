import { describe, expect, it } from 'vitest';
import { MODULES } from '@/config/modules';
import { filterModules, firstAuthorizedPath, hasAnyPermission, hasPermission } from './permission';

describe('权限纯函数', () => {
  it('超级管理员通配放行', () => {
    expect(hasPermission(['*'], 'meta:object:read')).toBe(true);
  });

  it('普通权限精确匹配', () => {
    expect(hasPermission(['meta:object:read'], 'meta:object:read')).toBe(true);
    expect(hasPermission(['meta:object:read'], 'meta:object:write')).toBe(false);
  });

  it('hasAnyPermission 命中任意一个即可', () => {
    expect(hasAnyPermission(['a'], ['b', 'a'])).toBe(true);
    expect(hasAnyPermission(['c'], ['b', 'a'])).toBe(false);
  });

  it('过滤无权限模块并返回首个可达路径', () => {
    const filtered = filterModules(MODULES, ['workspace:dashboard:read']);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.key).toBe('workspace');
    expect(firstAuthorizedPath(MODULES, ['workspace:dashboard:read'])).toBe('/dashboard');
    expect(firstAuthorizedPath(MODULES, [])).toBeNull();
  });
});
