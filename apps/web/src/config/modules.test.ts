import { describe, expect, it } from 'vitest';
import { IMPLEMENTED_PAGES, MODULES, getAllNavItems } from '@/config/modules';

describe('modules SSOT', () => {
  it('路由 name 与 path 唯一', () => {
    const items = getAllNavItems();
    expect(new Set(items.map((item) => item.name)).size).toBe(items.length);
    expect(new Set(items.map((item) => item.path)).size).toBe(items.length);
  });

  it('每个菜单都有非空权限码', () => {
    for (const item of getAllNavItems()) {
      expect(item.permission.trim().length).toBeGreaterThan(0);
    }
  });

  it('已实现页面必须先在模块表中登记', () => {
    const names = new Set(getAllNavItems().map((item) => item.name));
    for (const name of Object.keys(IMPLEMENTED_PAGES)) {
      expect(names.has(name)).toBe(true);
    }
  });

  it('模块 key 唯一', () => {
    expect(new Set(MODULES.map((module) => module.key)).size).toBe(MODULES.length);
  });
});
