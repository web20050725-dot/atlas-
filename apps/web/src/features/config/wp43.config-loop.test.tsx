import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { validateFlowDefinition } from '@atlas/flow-core';
import { describe, expect, it, vi } from 'vitest';
import { configApi } from './api';
import {
  createBlankFlowDefinition,
  findFlowNode,
  insertFlowNodeAfter,
  removeFlowNode,
  updateFlowNode,
} from './flow-editor.utils';
import FormDesignerPage from './pages/FormDesignerPage';

describe('WP-43 管理员完整配置闭环（UX-T09 / J08）', () => {
  it('流程编排工具：新建空白流 → 插入审批/抄送/条件分支 → 修改审批人 → 删除节点，全程通过 flow-core 强校验', () => {
    const blank = createBlankFlowDefinition('提交出差申请');
    expect(validateFlowDefinition(blank).valid).toBe(true);

    // 在 start 后插入审批节点
    const step1 = insertFlowNodeAfter(blank.root, 'start', 'approve', 'days');
    expect(validateFlowDefinition({ root: step1.root }).valid).toBe(true);

    // 修改插入节点为财务经理角色审批
    const renamedRoot = updateFlowNode(step1.root, step1.insertedId, (node) =>
      node.type === 'approve'
        ? {
            ...node,
            name: '财务复核',
            assigneeStrategy: { type: 'role', roleCodes: ['finance_manager'] },
          }
        : node,
    );
    const updated = findFlowNode(renamedRoot, step1.insertedId);
    expect(updated?.name).toBe('财务复核');
    expect(validateFlowDefinition({ root: renamedRoot }).valid).toBe(true);

    // 再插入一个条件分支与抄送节点
    const step2 = insertFlowNodeAfter(renamedRoot, step1.insertedId, 'condition_gateway', 'days');
    expect(validateFlowDefinition({ root: step2.root }).valid).toBe(true);

    const step3 = insertFlowNodeAfter(step2.root, step2.insertedId, 'cc', 'days');
    expect(validateFlowDefinition({ root: step3.root }).valid).toBe(true);

    // 删除刚插入的抄送节点，流结构依然有效
    const afterRemove = removeFlowNode(step3.root, step3.insertedId);
    expect(findFlowNode(afterRemove, step3.insertedId)).toBeNull();
    expect(validateFlowDefinition({ root: afterRemove }).valid).toBe(true);
  });

  it('表单设计器支持新增必填字段、实时预览并生成 field.add 变更集', async () => {
    vi.spyOn(configApi, 'forms').mockResolvedValue([
      {
        code: 'expense_reimbursement',
        name: '费用报销单',
        version: 1,
        updatedAt: '2026-12-18 10:00',
        fields: [
          { code: 'reason', name: '报销事由', type: 'text', required: true },
          { code: 'amount', name: '报销金额', type: 'number', required: true },
        ],
      },
    ]);
    vi.spyOn(configApi, 'form').mockResolvedValue({
      definition: {
        code: 'expense_reimbursement',
        name: '费用报销单',
        version: 1,
        updatedAt: '2026-12-18 10:00',
        fields: [
          { code: 'reason', name: '报销事由', type: 'text', required: true },
          { code: 'amount', name: '报销金额', type: 'number', required: true },
        ],
      },
      schema: {
        fields: [
          { code: 'reason', name: '报销事由', type: 'text', required: true },
          { code: 'amount', name: '报销金额', type: 'number', required: true },
        ],
      },
    });
    const createCsSpy = vi.spyOn(configApi, 'createChangeset').mockResolvedValue({
      id: 'cs-form-1',
      status: 'DRAFT',
      configVersion: 13,
    });
    const applyCsSpy = vi.spyOn(configApi, 'applyChangeset').mockResolvedValue({
      changeset: { id: 'cs-form-1', status: 'applied' },
      targetVersion: 13,
      title: '调整表单',
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/meta/forms?code=expense_reimbursement']}>
          <FormDesignerPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // 等待表单与字段加载完成后再点击「新增字段」
    await screen.findByText('共 2 个可见字段');
    const addBtn = screen.getByRole('button', { name: /新增字段/ });
    fireEvent.click(addBtn);

    fireEvent.change(screen.getByLabelText('字段名称'), { target: { value: '项目编号' } });
    fireEvent.click(screen.getByLabelText('设为必填字段'));
    fireEvent.click(screen.getByRole('button', { name: '添加到表单' }));

    expect(await screen.findAllByText(/项目编号/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /保存并发布/ }));
    await waitFor(() => {
      expect(createCsSpy).toHaveBeenCalledTimes(1);
      const arg = createCsSpy.mock.calls[0]?.[0];
      expect(arg?.operations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            op: 'field.add',
            objectCode: 'expense_reimbursement',
            field: expect.objectContaining({ name: '项目编号', required: true }),
          }),
        ]),
      );
      expect(applyCsSpy).toHaveBeenCalledWith('cs-form-1');
    });
  });
});
