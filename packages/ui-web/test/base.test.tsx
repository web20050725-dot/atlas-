import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  FormDrawer,
  Guard,
  PageHeader,
  StatusTag,
  Watermark,
  watermarkDataUrl,
  type DataTableColumn,
} from '../src';

interface Row {
  id: string;
  name: string;
  amount: number;
}

const columns: DataTableColumn<Row>[] = [
  { accessorKey: 'name', header: '名称' },
  { accessorKey: 'amount', header: '金额', cell: ({ getValue }) => `¥${String(getValue())}` },
];

describe('基础组件', () => {
  it('DataTable 渲染数据、空态与分页操作', () => {
    const onPageChange = vi.fn();
    const { rerender } = render(
      <DataTable
        columns={columns}
        data={[{ id: '1', name: '差旅报销', amount: 120 }]}
        rowKey={(row) => row.id}
        pagination={{ page: 1, pageSize: 10, total: 25, onPageChange }}
      />,
    );
    expect(screen.getByText('差旅报销')).toBeInTheDocument();
    expect(screen.getByText('¥120')).toBeInTheDocument();
    expect(screen.getByText('共 25 条，第 1 / 3 页')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('下一页'));
    expect(onPageChange).toHaveBeenCalledWith(2);

    rerender(
      <DataTable columns={columns} data={[]} rowKey={(row) => row.id} emptyTitle="没有记录" />,
    );
    expect(screen.getByText('没有记录')).toBeInTheDocument();
  });

  it('DataTable 错误态优先于表格渲染', () => {
    render(<DataTable columns={columns} data={[]} rowKey={(row) => row.id} error="网络异常" />);
    expect(screen.getByRole('alert')).toHaveTextContent('网络异常');
  });

  it('FilterBar 修改、提交与重置', () => {
    const onChange = vi.fn();
    const onSearch = vi.fn();
    const onReset = vi.fn();
    render(
      <FilterBar
        fields={[
          { key: 'keyword', label: '关键词' },
          {
            key: 'status',
            label: '状态',
            type: 'select',
            options: [{ value: 'RUNNING', label: '运行中' }],
          },
        ]}
        value={{ keyword: '', status: '' }}
        onChange={onChange}
        onSearch={onSearch}
        onReset={onReset}
      />,
    );
    fireEvent.change(screen.getByLabelText('关键词'), { target: { value: '采购' } });
    expect(onChange).toHaveBeenCalledWith({ keyword: '采购', status: '' });
    fireEvent.click(screen.getByText('查询'));
    expect(onSearch).toHaveBeenCalled();
    fireEvent.click(screen.getByText('重置'));
    expect(onReset).toHaveBeenCalled();
  });

  it('Guard、StatusTag、PageHeader、EmptyState 与 ErrorState 正常渲染', () => {
    render(
      <>
        <Guard allow={false} fallback={<span>无权限</span>}>
          <span>机密内容</span>
        </Guard>
        <StatusTag label="已通过" tone="success" />
        <PageHeader title="审批中心" description="待我处理" actions={<button>新建</button>} />
        <EmptyState title="暂无待办" />
        <ErrorState title="服务异常" />
      </>,
    );
    expect(screen.getByText('无权限')).toBeInTheDocument();
    expect(screen.queryByText('机密内容')).not.toBeInTheDocument();
    expect(screen.getByText('已通过')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '审批中心' })).toBeInTheDocument();
    expect(screen.getByText('暂无待办')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('服务异常');
  });

  it('FormDrawer 可通过关闭按钮和 Escape 关闭', () => {
    const onClose = vi.fn();
    render(
      <FormDrawer open title="编辑表单" onClose={onClose}>
        表单内容
      </FormDrawer>,
    );
    expect(screen.getByRole('dialog', { name: '编辑表单' })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('关闭'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('Watermark 不渲染 HTML，只生成转义后的背景图', () => {
    render(<Watermark text="张三 / 工号 001" subtext="<script>alert(1)</script>" />);
    const layer = screen.getByTestId('atlas-watermark');
    expect(layer).toHaveAttribute('aria-hidden', 'true');
    const url = watermarkDataUrl('张三 / 工号 001', '<script>alert(1)</script>');
    expect(url).toContain('data:image/svg+xml');
    const decoded = decodeURIComponent(url);
    expect(decoded).toContain('&lt;script&gt;');
    expect(decoded).not.toContain('<script>');
  });
});
