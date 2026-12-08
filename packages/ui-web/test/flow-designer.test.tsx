import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { FlowDefinition, FlowNode } from '@atlas/flow-core';
import { FlowDesigner, FlowDiffView, diffFlowDefinitions } from '../src';

const before: FlowDefinition = {
  root: {
    id: 'start',
    type: 'start',
    name: '员工发起',
    next: {
      id: 'approve',
      type: 'approve',
      name: '主管审批',
      assigneeStrategy: { type: 'role', roleCodes: ['manager'] },
      next: { id: 'end', type: 'end', name: '结束' },
    },
  },
};

const after: FlowDefinition = {
  root: {
    id: 'start',
    type: 'start',
    name: '员工发起',
    next: {
      id: 'approve',
      type: 'approve',
      name: '经理审批',
      assigneeStrategy: { type: 'role', roleCodes: ['manager'] },
      next: {
        id: 'cc',
        type: 'cc',
        name: '抄送财务',
        assigneeStrategy: { type: 'role', roleCodes: ['finance'] },
        next: { id: 'end', type: 'end', name: '结束' },
      },
    },
  },
};

describe('FlowDesigner', () => {
  it('渲染树形节点、处理人摘要与选择回调', () => {
    const onSelect = vi.fn();
    render(<FlowDesigner definition={before} onSelect={onSelect} />);
    expect(screen.getByText('员工发起')).toBeInTheDocument();
    expect(screen.getByText('主管审批')).toBeInTheDocument();
    expect(screen.getByText('角色 manager')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /主管审批/ }));
    expect(onSelect).toHaveBeenCalledWith('approve');
  });

  it('检测并阻断循环引用', () => {
    const loop: FlowNode = { id: 'loop', type: 'start', name: '循环发起' };
    loop.next = loop;
    render(<FlowDesigner definition={{ root: loop }} />);
    expect(screen.getByText('检测到循环引用：循环发起')).toBeInTheDocument();
  });

  it('计算节点新增、删除与变更状态', () => {
    const diff = diffFlowDefinitions(before, after);
    expect(diff.start).toBe('same');
    expect(diff.approve).toBe('changed');
    expect(diff.cc).toBe('added');
    expect(diff.end).toBe('same');
  });

  it('版本对比展示变更前后与计数', () => {
    render(<FlowDiffView before={before} after={after} />);
    expect(screen.getByText('变更前')).toBeInTheDocument();
    expect(screen.getByText('变更后')).toBeInTheDocument();
    expect(screen.getByText('新增 1')).toBeInTheDocument();
    expect(screen.getByText('变更 1')).toBeInTheDocument();
    expect(screen.getByText('经理审批')).toBeInTheDocument();
  });
});
