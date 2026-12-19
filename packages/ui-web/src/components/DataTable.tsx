import type { ReactNode } from 'react';
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { cn } from '../lib/cn';

export type DataTableColumn<T> = ColumnDef<T, unknown>;

export interface DataTablePagination {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  data: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: string | null;
  emptyTitle?: string;
  emptyDescription?: string;
  pagination?: DataTablePagination;
  onRowClick?: (row: T) => void;
  className?: string;
  footer?: ReactNode;
}

/**
 * 服务端分页表格。加载态、空态、错误态与分页栏统一封装；
 * 排序/筛选由页面把参数传给接口，不在前端对全量数据排序。
 */
export function DataTable<T>({
  columns,
  data,
  rowKey,
  loading = false,
  error,
  emptyTitle = '暂无数据',
  emptyDescription,
  pagination,
  onRowClick,
  className,
  footer,
}: DataTableProps<T>) {
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: rowKey,
    manualPagination: true,
  });

  const totalPages = pagination
    ? Math.max(1, Math.ceil(pagination.total / Math.max(1, pagination.pageSize)))
    : 1;

  if (error) {
    return <ErrorState title="列表加载失败" description={error} className={className} />;
  }

  return (
    <div className={cn('atlas-frosted-panel overflow-hidden rounded-card', className)}>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead className="border-b border-line bg-muted/45 dark:bg-muted/60">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th
                    key={header.id}
                    scope="col"
                    className="whitespace-nowrap px-4 py-3 text-left text-xs font-medium text-ink-2"
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 5 }).map((_, index) => (
                <tr key={`skeleton-${index}`} className="border-t border-line">
                  {columns.map((_column, columnIndex) => (
                    <td key={`skeleton-${index}-${columnIndex}`} className="px-4 py-3">
                      <span className="block h-4 w-full max-w-32 animate-pulse rounded bg-muted" />
                    </td>
                  ))}
                </tr>
              ))
            ) : table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={Math.max(1, columns.length)} className="p-2">
                  <EmptyState variant="inline" title={emptyTitle} description={emptyDescription} />
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  tabIndex={onRowClick ? 0 : undefined}
                  className={cn(
                    'border-t border-line/70 transition-colors',
                    onRowClick
                      ? 'cursor-pointer hover:bg-white/55 focus-visible:bg-white/65 focus-visible:outline-none dark:hover:bg-muted/50'
                      : 'hover:bg-white/30 dark:hover:bg-muted/25',
                  )}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  onKeyDown={
                    onRowClick
                      ? (event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            onRowClick(row.original);
                          }
                        }
                      : undefined
                  }
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-4 py-3 align-middle text-ink">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {footer}
      {pagination ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3 text-xs text-ink-2">
          <span className="num">
            共 {pagination.total} 条，第 {pagination.page} / {totalPages} 页
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="上一页"
              disabled={pagination.page <= 1 || loading}
              onClick={() => pagination.onPageChange(pagination.page - 1)}
              className="rounded-control border border-line p-1.5 hover:bg-muted disabled:opacity-40"
            >
              <ChevronLeft aria-hidden="true" className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label="下一页"
              disabled={pagination.page >= totalPages || loading}
              onClick={() => pagination.onPageChange(pagination.page + 1)}
              className="rounded-control border border-line p-1.5 hover:bg-muted disabled:opacity-40"
            >
              <ChevronRight aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
