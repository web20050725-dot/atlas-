import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ConditionBuilder } from '../src';

describe('ConditionBuilder', () => {
  const fields = [
    { value: 'amount', label: '金额', type: 'number' as const },
    {
      value: 'status',
      label: '状态',
      type: 'select' as const,
      options: [{ value: 'RUNNING', label: '运行中' }],
    },
  ];

  it('添加条件并输出条件 AST', () => {
    const onChange = vi.fn();
    render(
      <ConditionBuilder
        value={{ logic: 'and', conditions: [] }}
        onChange={onChange}
        fields={fields}
      />,
    );
    fireEvent.click(screen.getByText('添加条件'));
    expect(onChange).toHaveBeenLastCalledWith({
      logic: 'and',
      conditions: [{ field: 'amount', op: 'eq' }],
    });
  });

  it('切换 and/or、选择字段与运算符', () => {
    const onChange = vi.fn();
    render(
      <ConditionBuilder
        value={{ logic: 'and', conditions: [{ field: 'amount', op: 'eq', value: 100 }] }}
        onChange={onChange}
        fields={fields}
      />,
    );
    fireEvent.click(screen.getByText('或'));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ logic: 'or' }));

    fireEvent.change(screen.getByLabelText('条件字段'), { target: { value: 'status' } });
    expect(onChange).toHaveBeenLastCalledWith({
      logic: 'and',
      conditions: [{ field: 'status', op: 'eq' }],
    });

    fireEvent.change(screen.getByLabelText('条件运算符'), { target: { value: 'neq' } });
    expect(onChange).toHaveBeenLastCalledWith({
      logic: 'and',
      conditions: [{ field: 'amount', op: 'neq', value: 100 }],
    });
  });

  it('空值运算符隐藏值输入', () => {
    render(
      <ConditionBuilder
        value={{ logic: 'and', conditions: [{ field: 'amount', op: 'is_empty' }] }}
        onChange={vi.fn()}
        fields={fields}
      />,
    );
    expect(screen.queryByLabelText('条件值')).not.toBeInTheDocument();
    expect(screen.getByText(/amount 为空/)).toBeInTheDocument();
  });

  it('支持嵌套条件组与删除', () => {
    const onChange = vi.fn();
    render(
      <ConditionBuilder
        value={{
          logic: 'and',
          conditions: [
            { field: 'amount', op: 'gt', value: 0 },
            { logic: 'or', conditions: [{ field: 'status', op: 'eq', value: 'RUNNING' }] },
          ],
        }}
        onChange={onChange}
        fields={fields}
      />,
    );
    expect(screen.getByText('删除组')).toBeInTheDocument();
    fireEvent.click(screen.getByText('删除组'));
    expect(onChange).toHaveBeenLastCalledWith({
      logic: 'and',
      conditions: [{ field: 'amount', op: 'gt', value: 0 }],
    });
  });
});
