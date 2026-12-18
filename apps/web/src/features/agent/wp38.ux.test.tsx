import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '@/app/pages/LoginPage';
import { useSessionStore } from '@/stores/session';
import { AgentDrawer } from './components/AgentDrawer';

vi.mock('./api', () => ({
  agentApi: {
    createConversation: vi.fn(async (mode: string) => ({
      id: `conv-${mode}`,
      mode,
      channel: 'web',
      createdAt: '2026-12-18T00:00:00Z',
      updatedAt: '2026-12-18T00:00:00Z',
    })),
    messages: vi.fn(async () => ({ items: [] })),
    chat: vi.fn(async () => ({
      messageId: 'm-1',
      answer: '已收到',
      citations: [],
      usage: null,
      degraded: false,
      guardHits: { invalidCitations: [], redactedTitles: [] },
    })),
  },
}));

afterEach(() => {
  useSessionStore.setState({ user: null, status: 'anonymous' });
});

function renderWithProviders(ui: React.ReactNode, initialPath = '/dashboard') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('WP-38 前端体验止血（UX-T02 / UX-T04）', () => {
  it('UX-T02 登录页不再暴露 Dialog + Config、脚手架与 MSW 等研发词', () => {
    renderWithProviders(<LoginPage />, '/login');
    const bodyText = document.body.textContent ?? '';
    expect(bodyText).not.toMatch(/Dialog \+ Config|脚手架|MSW/);
    expect(screen.getByText(/简单好用/)).toBeInTheDocument();
  });

  it('UX-T04 普通员工打开抽屉仅见「办事助手 / 制度问答」，无配置助手入口且可手动切换', async () => {
    useSessionStore.setState({
      status: 'authenticated',
      user: {
        id: 'u-emp',
        username: 'emp',
        name: '普通员工',
        isConfigAdmin: false,
        permissions: ['workspace:dashboard:read'],
        dataScope: 'self',
        configVersion: 12,
        mustChangePassword: false,
      },
    });
    renderWithProviders(<AgentDrawer open onClose={vi.fn()} />, '/meta/forms');

    expect(screen.getByRole('tab', { name: '办事助手' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '制度问答' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '配置助手' })).not.toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toContain('受控工具');

    fireEvent.click(screen.getByRole('tab', { name: '制度问答' }));
    expect(screen.getByRole('tab', { name: '制度问答' })).toHaveAttribute('aria-selected', 'true');
  });

  it('UX-T04 配置管理员打开抽屉可在「办事 / 问答 / 配置」三模式间显式切换', () => {
    useSessionStore.setState({
      status: 'authenticated',
      user: {
        id: 'u-admin',
        username: 'admin',
        name: '管理员',
        isConfigAdmin: true,
        permissions: ['*'],
        dataScope: 'all',
        configVersion: 12,
        mustChangePassword: false,
      },
    });
    renderWithProviders(<AgentDrawer open onClose={vi.fn()} />, '/meta/forms');

    expect(screen.getByRole('tab', { name: '配置助手' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: '办事助手' }));
    expect(screen.getByRole('tab', { name: '办事助手' })).toHaveAttribute('aria-selected', 'true');
  });
});
