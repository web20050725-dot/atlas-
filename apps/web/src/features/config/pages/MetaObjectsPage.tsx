import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Database, ExternalLink, FilePlus2, Plus, SlidersHorizontal } from 'lucide-react';
import {
  Button,
  DataTable,
  FilterBar,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  Select,
  StatusTag,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
} from '@atlas/ui-web';
import { configApi } from '@/features/config/api';
import { queryKeys } from '@/lib/query';
import type { MetaObject } from '@/types/domain';

const GROUPS = ['企业办公', '财务管理', '供应链', '生产制造', '质量管理', '设备管理'];

export default function MetaObjectsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const objects = useQuery({ queryKey: queryKeys.config.objects, queryFn: configApi.objects });
  const [filters, setFilters] = useState<FilterValues>({ keyword: '', group: '', status: '' });
  const [createOpen, setCreateOpen] = useState(false);
  const [activeObject, setActiveObject] = useState<MetaObject | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [group, setGroup] = useState('企业办公');

  const create = useMutation({
    mutationFn: () =>
      configApi.createChangeset({
        title: `新建业务单据「${name}」`,
        operations: [{ type: 'create', resource: 'meta.object', payload: { code, name, group } }],
        autoApply: false,
      }),
    onSuccess: (result) => {
      toast.success(`修改草稿 ${result.id} 已保存，确认发布后即可启用`);
      setCreateOpen(false);
      setName('');
      setCode('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.objects });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  const groupOptions = useMemo(() => {
    const set = new Set<string>(GROUPS);
    for (const item of objects.data ?? []) {
      if (item.group) set.add(item.group);
    }
    return Array.from(set).map((g) => ({ value: g, label: g }));
  }, [objects.data]);

  const filterFields: FilterField[] = useMemo(
    () => [
      { key: 'keyword', label: '搜索单据', placeholder: '搜索单据名称、编码或分组…' },
      { key: 'group', label: '所属分组', type: 'select', options: groupOptions },
      {
        key: 'status',
        label: '状态',
        type: 'select',
        options: [
          { value: 'ACTIVE', label: '已发布' },
          { value: 'DRAFT', label: '草稿' },
        ],
      },
    ],
    [groupOptions],
  );

  const rows = useMemo(() => {
    const kw = (filters.keyword ?? '').trim().toLowerCase();
    return (objects.data ?? []).filter((item) => {
      if (filters.group && item.group !== filters.group) return false;
      if (filters.status && item.status !== filters.status) return false;
      if (kw && !`${item.name} ${item.code} ${item.group}`.toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [objects.data, filters]);

  const columns: DataTableColumn<MetaObject>[] = [
    {
      accessorKey: 'name',
      header: '业务对象',
      cell: ({ row }) => (
        <div className="flex items-center gap-2.5">
          <Database className="h-4 w-4 shrink-0 text-ink-3" />
          <div>
            <p className="font-medium text-ink">{row.original.name}</p>
            <p className="num text-xs text-ink-3">{row.original.code}</p>
          </div>
        </div>
      ),
    },
    { accessorKey: 'group', header: '分组' },
    {
      accessorKey: 'fieldCount',
      header: '字段数',
      cell: ({ row }) => <span className="num text-ink-2">{row.original.fieldCount}</span>,
    },
    {
      accessorKey: 'recordCount',
      header: '记录数',
      cell: ({ row }) => (
        <span className="num text-ink-2">{row.original.recordCount.toLocaleString('zh-CN')}</span>
      ),
    },
    {
      accessorKey: 'updatedAt',
      header: '最近更新',
      cell: ({ row }) => <span className="num text-xs text-ink-3">{row.original.updatedAt}</span>,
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
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <div className="flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
          <Button size="sm" variant="ghost" onClick={() => setActiveObject(row.original)}>
            详情
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => navigate(`/meta/forms?code=${encodeURIComponent(row.original.code)}`)}
          >
            编辑表单
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="业务对象"
        description="管理公司各类业务单据与台账；点击任意行可查看详情，或直接跳转到对应表单设计与填单入口。"
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" /> 新建单据类型
          </Button>
        }
      />

      <FilterBar
        fields={filterFields}
        value={filters}
        onChange={setFilters}
        onReset={() => setFilters({ keyword: '', group: '', status: '' })}
        extra={<span className="num text-xs text-ink-3">共 {rows.length} 类业务单据</span>}
      />

      <DataTable
        columns={columns}
        data={rows}
        rowKey={(row) => row.id}
        onRowClick={(row) => setActiveObject(row)}
        loading={objects.isLoading}
        error={
          objects.isError
            ? objects.error instanceof Error
              ? objects.error.message
              : '加载失败，请刷新重试'
            : undefined
        }
      />

      <FormDrawer
        open={Boolean(activeObject)}
        title={activeObject?.name ?? '业务单据详情'}
        description={activeObject ? `所属分组：${activeObject.group}` : undefined}
        onClose={() => setActiveObject(null)}
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="outline" onClick={() => setActiveObject(null)}>
              关闭
            </Button>
            {activeObject && (
              <>
                <Button
                  variant="outline"
                  onClick={() => {
                    const targetCode = activeObject.code;
                    setActiveObject(null);
                    navigate(`/workspace/apply?object=${encodeURIComponent(targetCode)}`);
                  }}
                >
                  <FilePlus2 className="h-4 w-4" /> 去发起申请
                </Button>
                <Button
                  onClick={() => {
                    const targetCode = activeObject.code;
                    setActiveObject(null);
                    navigate(`/meta/forms?code=${encodeURIComponent(targetCode)}`);
                  }}
                >
                  <SlidersHorizontal className="h-4 w-4" /> 编辑表单与条件
                </Button>
              </>
            )}
          </div>
        }
      >
        {activeObject && (
          <div className="space-y-4">
            <dl className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
              <div className="grid grid-cols-[110px_1fr] gap-2 px-3.5 py-2.5">
                <dt className="text-ink-3">单据名称</dt>
                <dd className="font-medium text-ink">{activeObject.name}</dd>
              </div>
              <div className="grid grid-cols-[110px_1fr] gap-2 px-3.5 py-2.5">
                <dt className="text-ink-3">唯一编码</dt>
                <dd className="num text-ink-2">{activeObject.code}</dd>
              </div>
              <div className="grid grid-cols-[110px_1fr] gap-2 px-3.5 py-2.5">
                <dt className="text-ink-3">所属分组</dt>
                <dd className="text-ink">{activeObject.group}</dd>
              </div>
              <div className="grid grid-cols-[110px_1fr] gap-2 px-3.5 py-2.5">
                <dt className="text-ink-3">字段数量</dt>
                <dd className="num text-ink">{activeObject.fieldCount} 个</dd>
              </div>
              <div className="grid grid-cols-[110px_1fr] gap-2 px-3.5 py-2.5">
                <dt className="text-ink-3">累计记录</dt>
                <dd className="num text-ink">{activeObject.recordCount.toLocaleString('zh-CN')} 条</dd>
              </div>
              <div className="grid grid-cols-[110px_1fr] gap-2 px-3.5 py-2.5">
                <dt className="text-ink-3">启用状态</dt>
                <dd>
                  <StatusTag
                    label={activeObject.status === 'ACTIVE' ? '已发布' : '草稿'}
                    tone={activeObject.status === 'ACTIVE' ? 'success' : 'warning'}
                  />
                </dd>
              </div>
              <div className="grid grid-cols-[110px_1fr] gap-2 px-3.5 py-2.5">
                <dt className="text-ink-3">最近更新</dt>
                <dd className="num text-xs text-ink-2">{activeObject.updatedAt}</dd>
              </div>
            </dl>
            <div className="rounded-xl border border-line bg-muted/45 p-3.5 text-xs leading-5 text-ink-2">
              <p className="font-medium text-ink">快捷入口</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const targetCode = activeObject.code;
                    setActiveObject(null);
                    navigate(`/workspace/applications?object=${encodeURIComponent(targetCode)}`);
                  }}
                >
                  <ExternalLink className="h-3.5 w-3.5" /> 查看相关申请记录
                </Button>
              </div>
            </div>
          </div>
        )}
      </FormDrawer>

      <FormDrawer
        open={createOpen}
        title="新建业务单据类型"
        description="会先保存为待发布修改草稿，确认发布后即可在「发起申请」中使用。"
        onClose={() => setCreateOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button disabled={!name.trim() || !code.trim() || create.isPending} onClick={() => create.mutate()}>
              {create.isPending ? '正在保存…' : '保存修改草稿'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="单据名称" required>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：出差申请单"
            />
          </FormField>
          <FormField label="唯一标识" required hint="英文小写与下划线，创建后不可更改">
            <Input
              className="num"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="例如：business_trip"
            />
          </FormField>
          <FormField label="所属分组" required>
            <Select value={group} onChange={(event) => setGroup(event.target.value)}>
              {GROUPS.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </Select>
          </FormField>
        </div>
      </FormDrawer>
    </div>
  );
}
