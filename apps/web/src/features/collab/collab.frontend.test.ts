import { describe, expect, it } from 'vitest';
import { IMPLEMENTED_PAGES, MODULES } from '@/config/modules';
import { queryKeys } from '@/lib/query';

describe('WP-34 协同办公前端路由（COL）', () => {
  it('注册协同办公模块与公告/汇报/日程/项目/文档库菜单', () => {
    const collab = MODULES.find((module) => module.key === 'collab');
    expect(collab?.label).toBe('协同办公');
    expect(collab?.children.map((item) => item.path)).toEqual([
      '/collab/announcements',
      '/collab/reports',
      '/collab/schedules',
      '/collab/projects',
      '/collab/docs',
    ]);
    for (const item of collab?.children ?? []) {
      expect(item.permission).toBe('collab:read');
      expect(typeof IMPLEMENTED_PAGES[item.name]).toBe('function');
    }
  });

  it('协同办公查询键按资源维度隔离，供公告/汇报/日程/项目/文档刷新复用', () => {
    expect(queryKeys.collab.announcements({ pageSize: 50 })).toEqual([
      'collab',
      'announcements',
      { pageSize: 50 },
    ]);
    expect(queryKeys.collab.reportTemplates).toEqual(['collab', 'report-templates']);
    expect(queryKeys.collab.schedules({ from: 'a', to: 'b' })).toEqual([
      'collab',
      'schedules',
      { from: 'a', to: 'b' },
    ]);
    expect(queryKeys.collab.project('p1')).toEqual(['collab', 'projects', 'detail', 'p1']);
    expect(queryKeys.collab.docTree).toEqual(['collab', 'docs', 'tree']);
    expect(queryKeys.collab.documentPreview('d1', 2)).toEqual([
      'collab',
      'docs',
      'preview',
      'd1',
      2,
    ]);
  });
});