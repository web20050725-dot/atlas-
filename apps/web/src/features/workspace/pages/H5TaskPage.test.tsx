import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import H5TaskPage from './H5TaskPage';
import { systemApi } from '@/features/system/api';

vi.mock('@/features/system/api', () => ({
  systemApi: {
    h5Task: vi.fn(),
    h5Action: vi.fn(),
  },
}));

const task = {
  id: 'task-2',
  code: 'CG-20261208-0007',
  title: '冲压车间模具采购申请',
  objectCode: 'purchase_order',
  applicantName: '陈晨',
  orgUnitName: '冲压车间',
  amount: 8600,
  status: 'PENDING' as const,
  currentNode: '总经理审批',
  createdAt: '2026-12-08 07:36',
  urgency: 'urgent' as const,
  fields: [{ label: '供应商', value: '东莞精模具制造有限公司' }],
  timeline: [],
};

describe('H5 待办详情（FE-T03）', () => {
  it('通过 OpenClaw 短链查看并处理待办', async () => {
    vi.mocked(systemApi.h5Task).mockResolvedValue({
      token: 'claw-token',
      task,
      expiresAt: '2026-12-08 12:05',
      allowedActions: ['approve', 'reject'],
    });
    vi.mocked(systemApi.h5Action).mockResolvedValue({ status: 'APPROVED' });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/h5/claw-token']}>
          <Routes>
            <Route path="/h5/:token" element={<H5TaskPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('冲压车间模具采购申请')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '通过' }));

    expect(await screen.findByText('已通过该待办')).toBeInTheDocument();
    await waitFor(() => {
      expect(systemApi.h5Action).toHaveBeenCalledWith('claw-token', {
        action: 'approve',
        comment: '',
      });
    });
  });
});
