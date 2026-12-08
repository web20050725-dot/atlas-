import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ChangesetPage from './ChangesetPage';
import { configApi } from '@/features/config/api';

vi.mock('@/features/config/api', () => ({
  configApi: {
    changesets: vi.fn(),
    createChangeset: vi.fn(),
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
  it('发布与一键撤回都通过变更集接口', async () => {
    vi.mocked(configApi.changesets).mockResolvedValue(changesets);
    vi.mocked(configApi.createChangeset).mockResolvedValue({
      id: 'c-new',
      status: 'APPROVED',
      configVersion: 13,
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ChangesetPage />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('采购审批流：总经理节点超时提醒')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /发布/ }));

    await waitFor(() => {
      expect(configApi.createChangeset).toHaveBeenCalledWith(
        expect.objectContaining({
          operations: [
            expect.objectContaining({
              type: 'publish',
              resource: 'config.changeset',
              payload: { id: 'c-2' },
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /一键撤回/ }));
    await waitFor(() => {
      expect(configApi.createChangeset).toHaveBeenCalledWith(
        expect.objectContaining({
          operations: [
            expect.objectContaining({
              type: 'rollback',
              resource: 'config.changeset',
              payload: { id: 'c-1' },
            }),
          ],
        }),
      );
    });
  });
});
