import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ChangesetPage from './ChangesetPage';
import { configApi } from '@/features/config/api';

vi.mock('@/features/config/api', () => ({
  configApi: {
    changesets: vi.fn(),
    createChangeset: vi.fn(),
    applyChangeset: vi.fn(),
    rollbackToVersion: vi.fn(),
  },
}));

const changesets = [
  {
    id: 'c-1',
    title: '费用报销表单：增加大额说明联动',
    source: 'ui' as const,
    status: 'APPROVED' as const,
    operatorName: '演示管理员',
    operations: 2,
    createdAt: '2026-12-06 15:18',
    publishedAt: '2026-12-06 15:20',
    summary: '修改字段 reason 的必填规则',
    baseVersion: 11,
    targetVersion: 12,
  },
  {
    id: 'c-2',
    title: '采购审批流：总经理节点超时提醒',
    source: 'template' as const,
    status: 'PENDING' as const,
    operatorName: '王强',
    operations: 1,
    createdAt: '2026-12-07 11:02',
    summary: '增加 24 小时提醒',
  },
];

describe('配置版本（FE-T04）', () => {
  it('发布走 apply 接口并需二次确认，一键撤回生成新变更集', async () => {
    vi.mocked(configApi.changesets).mockResolvedValue(changesets);
    vi.mocked(configApi.applyChangeset).mockResolvedValue({
      changeset: { id: 'c-2', status: 'applied' },
      targetVersion: 13,
      source: 'template',
      title: '采购审批流：总经理节点超时提醒',
    });
    vi.mocked(configApi.rollbackToVersion).mockResolvedValue({
      id: 'c-new',
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ChangesetPage />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('采购审批流：总经理节点超时提醒')).toBeInTheDocument();

    // 点击列表中的「发布」触发确认弹窗
    fireEvent.click(screen.getByRole('button', { name: /^发布$/ }));
    expect(await screen.findByText('确认发布配置变更集？')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认发布' }));

    await waitFor(() => {
      expect(configApi.applyChangeset).toHaveBeenCalledWith('c-2');
    });

    // 点击列表中的「一键撤回」触发确认弹窗
    fireEvent.click(screen.getByRole('button', { name: /一键撤回/ }));
    expect(await screen.findByText('确认生成回滚变更集？')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认撤回' }));

    await waitFor(() => {
      expect(configApi.rollbackToVersion).toHaveBeenCalledWith(11);
    });
  });
});
