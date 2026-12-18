import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { humanizeErrorMessage } from '@/lib/http';
import { agentApi } from './api';
import { AgentChatPanel } from './components/AgentChatPanel';

function renderPanel(mode: 'action' | 'config' = 'action', allowPublish = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AgentChatPanel mode={mode} allowPublish={allowPublish} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('WP-41 草稿卡片可改/补附件/过期恢复与交互打磨（UX-T06 / UX-015）', () => {
  it('UX-T06 办事草稿支持卡片内修改金额、上传附件与过期后一键重新生成', async () => {
    vi.spyOn(agentApi, 'createConversation').mockResolvedValue({
      id: 'conv-wp41',
      mode: 'action',
      channel: 'web',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    vi.spyOn(agentApi, 'messages').mockResolvedValue({
      items: [
        {
          id: 'm-draft-1',
          role: 'assistant',
          content: '已生成费用报销单草稿，请核对后提交。',
          cardJson: {
            type: 'action_draft',
            draftId: 'draft-1',
            intent: 'create_record',
            objectCode: 'office_expense',
            objectName: '费用报销单',
            summary: '费用报销单 · 金额 86 元 · 报销事由：打车去机场',
            fields: [
              { code: 'reason', label: '报销事由', type: 'text', value: '打车去机场', required: true },
              { code: 'total_amount', label: '报销金额', type: 'number', value: 86, required: true },
            ],
            attachments: [],
            missingFields: [],
            expired: false,
            expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          },
          createdAt: new Date().toISOString(),
        },
        {
          id: 'm-draft-expired',
          role: 'assistant',
          content: '之前的草稿已过期，点击按钮可恢复。',
          cardJson: {
            type: 'action_draft',
            draftId: 'draft-expired',
            intent: 'create_record',
            objectCode: 'office_expense',
            objectName: '过期报销草稿',
            summary: '过期报销草稿 · 金额 120 元',
            fields: [{ code: 'total_amount', label: '报销金额', type: 'number', value: 120 }],
            attachments: [{ fileId: 'f-old', filename: '旧发票.pdf' }],
            missingFields: [],
            expired: true,
            expiresAt: new Date(Date.now() - 60_000).toISOString(),
          },
          createdAt: new Date().toISOString(),
        },
      ],
    });

    const updateSpy = vi.spyOn(agentApi, 'updateActionDraft').mockImplementation(
      async (_draftId, patch) => ({
        draftId: 'draft-1',
        status: 'pending',
        card: {
          type: 'action_draft',
          draftId: 'draft-1',
          intent: 'create_record',
          objectCode: 'office_expense',
          objectName: '费用报销单',
          summary: `费用报销单 · 金额 ${patch.data?.total_amount ?? 96} 元`,
          fields: [
            { code: 'reason', label: '报销事由', type: 'text', value: String(patch.data?.reason ?? '打车去机场'), required: true },
            { code: 'total_amount', label: '报销金额', type: 'number', value: Number(patch.data?.total_amount ?? 96), required: true },
          ],
          attachments: patch.attachments ?? [],
          missingFields: [],
          expired: false,
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        },
      }),
    );

    const uploadSpy = vi.spyOn(agentApi, 'uploadFile').mockResolvedValue({
      id: 'file-new-1',
      filename: '打车电子发票.pdf',
      size: 2048,
    });

    const recreateSpy = vi.spyOn(agentApi, 'recreateActionDraft').mockResolvedValue({
      draftId: 'draft-reborn',
      status: 'pending',
      answer: '已为你重新生成「过期报销草稿」草稿，原填写内容和附件均已完整保留。',
      card: {
        type: 'action_draft',
        draftId: 'draft-reborn',
        intent: 'create_record',
        objectCode: 'office_expense',
        objectName: '过期报销草稿',
        summary: '过期报销草稿 · 金额 120 元 · 附件 1 个',
        fields: [{ code: 'total_amount', label: '报销金额', type: 'number', value: 120 }],
        attachments: [{ fileId: 'f-old', filename: '旧发票.pdf' }],
        missingFields: [],
        expired: false,
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      },
    });

    renderPanel('action');

    // 1. 点击「修改内容」并将金额改为 96 后保存
    const editBtn = await screen.findByRole('button', { name: /修改内容/ });
    fireEvent.click(editBtn);
    const amountInput = screen.getByLabelText('报销金额');
    fireEvent.change(amountInput, { target: { value: '96' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith('draft-1', {
        data: { reason: '打车去机场', total_amount: 96 },
      });
    });

    // 2. 上传发票附件
    const fileInput = screen.getByLabelText('上传发票或附件');
    const mockFile = new File(['pdf'], '打车电子发票.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [mockFile] } });

    await waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      expect(updateSpy).toHaveBeenCalledWith('draft-1', {
        attachments: [
          expect.objectContaining({ fileId: 'file-new-1', filename: '打车电子发票.pdf' }),
        ],
      });
    });
    expect(await screen.findByText('打车电子发票.pdf')).toBeTruthy();

    // 3. 过期草稿点击「一键重新生成」恢复原内容
    fireEvent.click(screen.getByRole('button', { name: /一键重新生成/ }));
    await waitFor(() => {
      expect(recreateSpy).toHaveBeenCalledWith('draft-expired');
    });
    expect(await screen.findByText(/原填写内容和附件均已完整保留/)).toBeTruthy();
  });

  it('配置变更卡片展示前后对比与一键撤回，外部工具按钮化隐藏命令行门槛', async () => {
    vi.spyOn(agentApi, 'createConversation').mockResolvedValue({
      id: 'conv-wp41-cfg',
      mode: 'config',
      channel: 'web',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    vi.spyOn(agentApi, 'messages').mockResolvedValue({
      items: [
        {
          id: 'm-cfg-1',
          role: 'assistant',
          content: '已发布审批流调整。',
          cardJson: {
            type: 'config_changeset',
            changesetId: 'cs-1',
            title: '采购审批流：5000 元以下不经过总经理',
            published: true,
            changes: [
              { label: '采购金额 < 5000 元', before: '部门经理 → 总经理', after: '仅部门经理审批' },
            ],
            impact: { affectedRecords: 12, runningFlows: 2, affectedUsers: 5, warnings: [] },
          },
          createdAt: new Date().toISOString(),
        },
        {
          id: 'm-ext-1',
          role: 'assistant',
          content: '已发现外部工具。',
          cardJson: {
            type: 'external_tools',
            tools: [
              {
                serverCode: 'erp_sync',
                name: '查询供应商开票信息',
                description: '实时拉取供应商税号',
                readOnlyHint: true,
              },
            ],
          },
          createdAt: new Date().toISOString(),
        },
      ],
    });
    const chatSpy = vi.spyOn(agentApi, 'chat').mockResolvedValue({
      messageId: 'm-reply',
      answer: '已执行。',
      citations: [],
      usage: null,
      degraded: false,
      guardHits: { invalidCitations: [], redactedTitles: [] },
    });

    renderPanel('config', true);

    expect(await screen.findByText('本次改动前后对比')).toBeTruthy();
    expect(screen.getByText('部门经理 → 总经理')).toBeTruthy();
    expect(screen.getByText('仅部门经理审批')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /一键撤回/ }));
    await waitFor(() => {
      expect(chatSpy).toHaveBeenCalledWith('conv-wp41-cfg', '改回上一版', undefined);
    });

    fireEvent.click(screen.getByRole('button', { name: '使用此工具' }));
    await waitFor(() => {
      expect(chatSpy).toHaveBeenCalledWith(
        'conv-wp41-cfg',
        'call_tool erp_sync 查询供应商开票信息 {}',
        undefined,
      );
    });
  });

  it('UX-015 错误提示大白话化：转换网络错误、HTTP 状态码与原始权限码', () => {
    expect(humanizeErrorMessage('Network Error')).toContain('网络连接异常');
    expect(humanizeErrorMessage('Request failed with status code 403', 403)).toContain('暂无此操作权限');
    expect(humanizeErrorMessage('缺少功能权限：obj:office_expense:create', 403)).toContain('请联系管理员开通');
    expect(humanizeErrorMessage('timeout of 30000ms exceeded')).toContain('超时');
  });
});
