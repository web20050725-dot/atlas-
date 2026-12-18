import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { agentApi } from './api';
import { AgentChatPanel } from './components/AgentChatPanel';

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
    chat: vi.fn(),
  },
}));

describe('WP-40 前端可点击引导卡片（suggestion_card / UX-T05）', () => {
  it('展示可点击快捷按钮与页面跳转链接，点击快捷按钮直接发送对应语句', async () => {
    vi.mocked(agentApi.chat)
      .mockResolvedValueOnce({
        messageId: 'm-1',
        answer: '当前智能理解较慢，已切为快捷模式。',
        citations: [],
        usage: null,
        degraded: true,
        guardHits: { invalidCitations: [], redactedTitles: [] },
        card: {
          type: 'suggestion_card',
          reason: 'model_unavailable',
          title: '常用快捷办理',
          options: [
            { label: '查看我的待办', path: '/flow/tasks' },
            { label: '发起报销', prompt: '报销昨天打车去机场 86 元' },
          ],
        },
      })
      .mockResolvedValueOnce({
        messageId: 'm-2',
        answer: '已生成报销草稿，请核对后确认。',
        citations: [],
        usage: null,
        degraded: false,
        guardHits: { invalidCitations: [], redactedTitles: [] },
      });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AgentChatPanel mode="action" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const textarea = await screen.findByPlaceholderText(/输入消息/);
    fireEvent.change(textarea, { target: { value: '你好' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    expect(await screen.findByText('常用快捷办理')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看我的待办' })).toHaveAttribute('href', '/flow/tasks');

    fireEvent.click(screen.getByRole('button', { name: '发起报销' }));
    await waitFor(() => {
      expect(agentApi.chat).toHaveBeenCalledWith('conv-action', '报销昨天打车去机场 86 元', undefined);
    });
  });
});
