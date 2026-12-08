import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { FormSchema } from '@atlas/form-core';
import { FormRenderer } from '../src';

const schema: FormSchema = {
  fields: [
    { code: 'amount', name: '金额', type: 'number', required: true },
    { code: 'reason', name: '原因', type: 'text' },
    {
      code: 'double',
      name: '双倍金额',
      type: 'formula',
      config: {
        expr: {
          type: 'call',
          name: 'MUL',
          args: [
            { type: 'field', path: 'amount' },
            { type: 'literal', value: 2 },
          ],
        },
      },
    },
    { code: 'hiddenNote', name: '隐藏说明', type: 'text', hidden: true },
  ],
  rules: [
    {
      id: 'require-reason',
      when: { field: 'amount', op: 'gt', value: 100 },
      effects: [{ type: 'require', fields: ['reason'] }],
    },
  ],
  subtables: [
    {
      code: 'items',
      name: '费用明细',
      minRows: 1,
      fields: [{ code: 'itemName', name: '名称', type: 'text', required: true }],
    },
  ],
};

describe('FormRenderer', () => {
  it('联动规则实时显示必填、公式实时计算且隐藏字段不渲染', () => {
    render(<FormRenderer schema={schema} onSubmit={vi.fn()} />);
    expect(screen.getAllByText('*')).toHaveLength(1);
    expect(screen.queryByLabelText('隐藏说明')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('金额'), { target: { value: '200' } });

    expect(screen.getAllByText('*')).toHaveLength(2);
    expect(document.getElementById('field-double')?.textContent).toBe('400');
  });

  it('提交时校验主表、子表必填并回填错误', () => {
    const onSubmit = vi.fn();
    render(<FormRenderer schema={schema} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText('金额'), { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getByText('原因不能为空')).toBeInTheDocument();
    expect(screen.getByText('费用明细至少需要 1 行')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('新增子表行并提交完整数据', () => {
    const onSubmit = vi.fn();
    render(<FormRenderer schema={schema} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText('金额'), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText('原因'), { target: { value: '客户拜访' } });
    fireEvent.click(screen.getByText('添加行'));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '高铁票' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 200, reason: '客户拜访', double: '400' }),
      { items: [{ itemName: '高铁票' }] },
    );
  });

  it('onChange 同步派生字段与子表数据', () => {
    const onChange = vi.fn();
    render(<FormRenderer schema={schema} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('金额'), { target: { value: '80' } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ amount: 80, double: '160' }),
      {},
    );
  });
});
