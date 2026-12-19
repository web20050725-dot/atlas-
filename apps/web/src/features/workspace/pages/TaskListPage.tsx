import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  DataTable,
  FilterBar,
  StatusTag,
  type DataTableColumn,
  type FilterValues,
} from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { workspaceApi } from '@/features/workspace/api';
import { getStatusMeta } from '@/config/status';
import { formatCurrency } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import type { TodoTask } from '@/types/domain';
import { cn } from '@/lib/utils';

const statusOptions = [
  { value: 'PENDING', label: '待处理' },
  { value: 'APPROVED', label: '已通过' },
  { value: 'REJECTED', label: '已驳回' },
];

export default function TaskListPage() {
  const navigate = useNavigate();
  const [filters, setFilters] = useState<FilterValues>({ keyword: '', status: '' });
  const [query, setQuery] = useState({ page: 1, pageSize: 10, keyword: '', status: '' });

  const tasks = useQuery({
    queryKey: queryKeys.tasks(query),
    queryFn: () => workspaceApi.tasks(query),
  });

  const columns: DataTableColumn<TodoTask>[] = [
    {
      accessorKey: 'code',
      header: '单号',
      cell: ({ row }) => <span className="num text-[13px] text-ink-2">{row.original.code}</span>,
    },
    {
      accessorKey: 'title',
      header: '事项',
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-ink">{row.original.title}</p>
          <p className="mt-1 text-xs text-ink-3">
            {row.original.applicantName} · {row.original.orgUnitName}
          </p>
        </div>
      ),
    },
    {
      accessorKey: 'amount',
      header: '金额',
      cell: ({ row }) => (
        <span className={cn('num', row.original.amount ? 'text-ink' : 'text-ink-3')}>
          {formatCurrency(row.original.amount)}
        </span>
      ),
    },
    { accessorKey: 'currentNode', header: '当前节点' },
    {
      accessorKey: 'createdAt',
      header: '发起时间',
      cell: ({ row }) => <span className="text-xs text-ink-3">{row.original.createdAt}</span>,
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => <StatusTag {...getStatusMeta(row.original.status)} />,
    },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <Button
          size="sm"
          variant={row.original.status === 'PENDING' ? 'outline' : 'ghost'}
          onClick={(event) => {
            event.stopPropagation();
            navigate(`/flow/tasks/${row.original.id}`);
          }}
        >
          {row.original.status === 'PENDING' ? '去审批' : '查看详情'}
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="我的待办"
        description="费用、采购、生产与设备任务统一进入同一待办池，点击「去审批」或任意行查看详情。"
        actions={
          <>
            <Button variant="outline" onClick={() => navigate('/dashboard')}>
              返回工作台
            </Button>
            <Button onClick={() => navigate('/workspace/apply')}>发起申请</Button>
          </>
        }
      />

      <FilterBar
        fields={[
          { key: 'keyword', label: '关键词', placeholder: '单号 / 标题 / 发起人' },
          { key: 'status', label: '状态', type: 'select', options: statusOptions },
        ]}
        value={filters}
        onChange={(next) => {
          setFilters(next);
          // 切换状态下拉时即时刷新列表
          if ((next.status ?? '') !== (filters.status ?? '')) {
            setQuery({
              page: 1,
              pageSize: 10,
              keyword: next.keyword ?? '',
              status: next.status ?? '',
            });
          }
        }}
        onSearch={() =>
          setQuery({
            page: 1,
            pageSize: 10,
            keyword: filters.keyword ?? '',
            status: filters.status ?? '',
          })
        }
        onReset={() => {
          setFilters({ keyword: '', status: '' });
          setQuery({ page: 1, pageSize: 10, keyword: '', status: '' });
        }}
      />

      <DataTable
        columns={columns}
        data={tasks.data?.items ?? []}
        rowKey={(row) => row.id}
        loading={tasks.isLoading}
        error={
          tasks.isError
            ? tasks.error instanceof Error
              ? tasks.error.message
              : '加载失败'
            : undefined
        }
        onRowClick={(row) => navigate(`/flow/tasks/${row.id}`)}
        pagination={
          tasks.data
            ? {
                page: tasks.data.page,
                pageSize: tasks.data.pageSize,
                total: tasks.data.total,
                onPageChange: (page) => setQuery((prev) => ({ ...prev, page })),
              }
            : undefined
        }
      />
    </div>
  );
}
