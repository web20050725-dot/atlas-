import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Database, Plus } from 'lucide-react';
import { DataTable, FormDrawer, StatusTag, type DataTableColumn } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { queryKeys } from '@/lib/query';
import type { MetaObject } from '@/types/domain';

export default function MetaObjectsPage() {
  const queryClient = useQueryClient();
  const objects = useQuery({ queryKey: queryKeys.config.objects, queryFn: configApi.objects });
  const [keyword, setKeyword] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [group, setGroup] = useState('企业办公');

  const create = useMutation({
    mutationFn: () =>
      configApi.createChangeset({
        title: `新建业务对象 ${name}`,
        operations: [{ type: 'create', resource: 'meta.object', payload: { code, name, group } }],
        autoApply: false,
      }),
    onSuccess: (result) => {
      toast.success(`变更集 ${result.id} 已创建`);
      setCreateOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.objects });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  const rows = (objects.data ?? []).filter((item) => {
    const text = `${item.name} ${item.code} ${item.group}`.toLowerCase();
    return text.includes(keyword.trim().toLowerCase());
  });

  const columns: DataTableColumn<MetaObject>[] = [
    {
      accessorKey: 'name',
      header: '业务对象',
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-ink-3" />
          <div>
            <p className="font-medium text-ink">{row.original.name}</p>
            <p className="font-mono text-[11px] text-ink-3">{row.original.code}</p>
          </div>
        </div>
      ),
    },
    { accessorKey: 'group', header: '分组' },
    {
      accessorKey: 'fieldCount',
      header: '字段数',
      cell: ({ row }) => <span className="num">{row.original.fieldCount}</span>,
    },
    {
      accessorKey: 'recordCount',
      header: '记录数',
      cell: ({ row }) => (
        <span className="num">{row.original.recordCount.toLocaleString('zh-CN')}</span>
      ),
    },
    {
      accessorKey: 'updatedAt',
      header: '最近更新',
      cell: ({ row }) => <span className="text-xs text-ink-3">{row.original.updatedAt}</span>,
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusTag
          label={row.original.status === 'ACTIVE' ? '已发布' : '草稿'}
          tone={row.original.status === 'ACTIVE' ? 'success' : 'warning'}
        />
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="业务对象"
        description="对象、字段、表单与流程构成元数据模型；对象编码一经使用不可改名。"
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" /> 新建对象
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="对象关键词"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="搜索对象名称 / 编码 / 分组"
          className="h-9 w-72 rounded-control border border-line bg-surface px-3 text-sm outline-none focus:border-primary"
        />
        <span className="text-xs text-ink-3">共 {rows.length} 个对象</span>
      </div>

      <DataTable
        columns={columns}
        data={rows}
        rowKey={(row) => row.id}
        loading={objects.isLoading}
        error={
          objects.isError
            ? objects.error instanceof Error
              ? objects.error.message
              : '加载失败'
            : undefined
        }
      />

      <FormDrawer
        open={createOpen}
        title="新建业务对象"
        description="先创建 DRAFT 变更集，发布后才生成物理表与记录接口。"
        onClose={() => setCreateOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button disabled={!name || !code || create.isPending} onClick={() => create.mutate()}>
              {create.isPending ? '正在创建…' : '创建变更集'}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <label className="block space-y-1 text-xs text-ink-2">
            对象名称
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="h-9 w-full rounded-control border border-line px-3 text-sm"
            />
          </label>
          <label className="block space-y-1 text-xs text-ink-2">
            对象编码
            <input
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="snake_case"
              className="h-9 w-full rounded-control border border-line px-3 font-mono text-sm"
            />
          </label>
          <label className="block space-y-1 text-xs text-ink-2">
            所属分组
            <select
              value={group}
              onChange={(event) => setGroup(event.target.value)}
              className="h-9 w-full rounded-control border border-line px-3 text-sm"
            >
              {['企业办公', '财务管理', '供应链', '生产制造', '质量管理', '设备管理'].map(
                (item) => (
                  <option key={item}>{item}</option>
                ),
              )}
            </select>
          </label>
        </div>
      </FormDrawer>
    </div>
  );
}
