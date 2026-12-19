import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuickHelpDrawer } from '@/app/components/QuickHelpDrawer';
import { MODULES } from '@/config/modules';
import { filterModules } from '@/lib/permission';
import { useSessionStore } from '@/stores/session';
import { workspaceApi } from './api';
import ApplyPage from './pages/ApplyPage';
import MyApplicationsPage from './pages/MyApplicationsPage';

vi.mock('./api', () => ({
  workspaceApi: {
    availableObjects: vi.fn(),
    objectSchema: vi.fn(),
    submitRecord: vi.fn(),
    listRecords: vi.fn(),
    getRecord: vi.fn(),
    withdrawFlow: vi.fn(),
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ user: null, status: 'anonymous' });
});

function renderWithProviders(ui: React.ReactNode, initialPath = '/workspace/apply') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('WP-39 员工日常工作台与首登引导（UX-T03 / UX-T07）', () => {
  it('UX-T03 普通员工菜单严格隔离：仅见日常办公（含发起申请/我的申请/我的待办），不含管理员配置项', () => {
    const employeeModules = filterModules(MODULES, [
      'workspace:dashboard:read',
      'flow:task:read',
      'collab:read',
    ]);
    expect(employeeModules.every((m) => m.section === 'daily')).toBe(true);
    const paths = employeeModules.flatMap((m) => m.children.map((c) => c.path));
    expect(paths).toContain('/workspace/apply');
    expect(paths).toContain('/workspace/applications');
    expect(paths).toContain('/flow/tasks');
    expect(paths).not.toContain('/meta/objects');
    expect(paths).not.toContain('/system/mcp');
    expect(paths).not.toContain('/agent/runs');
  });

  it('UX-T03 发起申请页：选单据、填表单、点提交调用真实创建接口', async () => {
    vi.mocked(workspaceApi.availableObjects).mockResolvedValue([
      {
        code: 'expense_reimbursement',
        name: '费用报销单',
        groupName: '财务与报销',
        canCreate: true,
        canRead: true,
      },
    ]);
    vi.mocked(workspaceApi.objectSchema).mockResolvedValue({
      code: 'expense_reimbursement',
      name: '费用报销单',
      groupName: '财务与报销',
      schema: {
        fields: [
          { code: 'title', name: '报销事由', type: 'text', required: true },
          { code: 'amount', name: '报销金额', type: 'number', required: true },
        ],
      },
      permissions: { read: true, create: true, update: true },
    });
    vi.mocked(workspaceApi.submitRecord).mockResolvedValue({
      id: 'rec-new',
      objectCode: 'expense_reimbursement',
      serialNo: 'BX-20261218-0002',
      title: '昨天打车去机场',
      status: 'submitted',
      flowStatus: 'running',
      flowSummary: { instanceId: 'inst-2', status: 'running', currentNodeName: '部门负责人审批' },
      data: { title: '昨天打车去机场', amount: 86 },
      createdAt: '2026-12-18 15:45',
    });

    renderWithProviders(<ApplyPage />, '/workspace/apply');

    const cardBtn = await screen.findByText('费用报销单');
    fireEvent.click(cardBtn);

    const titleInput = await screen.findByLabelText(/报销事由/);
    const amountInput = await screen.findByLabelText(/报销金额/);
    fireEvent.change(titleInput, { target: { value: '昨天打车去机场' } });
    fireEvent.change(amountInput, { target: { value: '86' } });

    fireEvent.click(screen.getByRole('button', { name: /提交审批/ }));

    await waitFor(() => {
      expect(workspaceApi.submitRecord).toHaveBeenCalledWith(
        'expense_reimbursement',
        expect.objectContaining({
          submit: true,
          data: expect.objectContaining({ title: '昨天打车去机场' }),
        }),
      );
    });
  });

  it('UX-T03 我的申请页：查看审批进度并支持撤回审批中的单据', async () => {
    vi.mocked(workspaceApi.availableObjects).mockResolvedValue([
      {
        code: 'expense_reimbursement',
        name: '费用报销单',
        groupName: '财务与报销',
        canCreate: true,
        canRead: true,
      },
    ]);
    vi.mocked(workspaceApi.objectSchema).mockResolvedValue({
      code: 'expense_reimbursement',
      name: '费用报销单',
      groupName: '财务与报销',
      schema: { fields: [{ code: 'amount', name: '报销金额', type: 'number' }] },
      permissions: { read: true, create: true, update: true },
    });
    const record = {
      id: 'rec-1',
      objectCode: 'expense_reimbursement',
      serialNo: 'BX-20261218-0001',
      title: '机场打车报销',
      status: 'submitted',
      flowStatus: 'running',
      flowSummary: { instanceId: 'inst-1', status: 'running', currentNodeName: '部门负责人审批' },
      data: { amount: 86 },
      createdAt: '2026-12-18 15:45',
    };
    vi.mocked(workspaceApi.listRecords).mockResolvedValue({
      items: [record],
      total: 1,
      page: 1,
      pageSize: 30,
    });
    vi.mocked(workspaceApi.getRecord).mockResolvedValue(record);
    vi.mocked(workspaceApi.withdrawFlow).mockResolvedValue({ status: 'withdrawn' });

    renderWithProviders(<MyApplicationsPage />, '/workspace/applications?object=expense_reimbursement');

    expect(await screen.findByText('机场打车报销')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看进度' }));

    expect(await screen.findByText(/1\. 已提交申请/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /撤回申请/ }));
    fireEvent.click(await screen.findByRole('button', { name: '确认撤回' }));

    await waitFor(() => {
      expect(workspaceApi.withdrawFlow).toHaveBeenCalledWith('inst-1');
    });
  });

  it('UX-T07 内置快速帮助抽屉按身份区分内容', () => {
    useSessionStore.setState({
      status: 'authenticated',
      user: {
        id: 'u-emp',
        username: 'emp',
        name: '小陈',
        isConfigAdmin: false,
        permissions: ['workspace:dashboard:read'],
        dataScope: 'self',
        configVersion: 12,
        mustChangePassword: false,
      },
    });
    const { unmount } = renderWithProviders(
      <QuickHelpDrawer open onClose={vi.fn()} onOpenAgent={vi.fn()} />,
    );
    expect(screen.queryByRole('tab', { name: /管理员上手/ })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /员工指南/ })).toHaveAttribute('aria-selected', 'true');
    unmount();

    useSessionStore.setState({
      status: 'authenticated',
      user: {
        id: 'u-admin',
        username: 'admin',
        name: '王总',
        isConfigAdmin: true,
        permissions: ['*'],
        dataScope: 'all',
        configVersion: 12,
        mustChangePassword: false,
      },
    });
    renderWithProviders(<QuickHelpDrawer open onClose={vi.fn()} onOpenAgent={vi.fn()} />);
    expect(screen.getByRole('tab', { name: /管理员上手/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/用 3 个问题自动搭好公司/)).toBeInTheDocument();
  });
});
