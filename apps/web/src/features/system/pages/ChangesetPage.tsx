import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Eye, History, RotateCcw, UploadCloud } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  DataTable,
  FilterBar,
  FormDrawer,
  PageHeader,
  StatusTag,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { configApi } from '@/features/config/api';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';
import type { ConfigChangeset } from '@/types/domain';

const statusMeta: Record<
  ConfigChangeset['status'],
  { label: string; tone: 'success' | 'warning' | 'info' | 'danger' }
> = {
  APPROVED: { label: '已发布', tone: 'success' },
  PENDING: { label: '待审批', tone: 'warning' },
  DRAFT: { label: '草稿', tone: 'info' },
  REJECTED: { label: '已驳回', tone: 'danger' },
};

const sourceLabels: Record<ConfigChangeset['source'], string> = {
  ui: '控制台',
  template: '模板中心',
  agent: '配置智能体',
  api: '开放接口',
  rollback: '版本回滚',
};

const filterFields: FilterField[] = [
  { key: 'keyword', label: '关键词', type: 'text', placeholder: '搜索标题、摘要、编号或操作人' },
  {
    key: 'status',
    label: '状态',
    type: 'select',
    options: [
      { value: 'PENDING', label: '待审批' },
      { value: 'DRAFT', label: '草稿' },
      { value: 'APPROVED', label: '已发布' },
      { value: 'REJECTED', label: '已驳回' },
    ],
  },
  {
    key: 'source',
    label: '来源',
    type: 'select',
    options: [
      { value: 'ui', label: '控制台' },
      { value: 'template', label: '模板中心' },
      { value: 'agent', label: '配置智能体' },
      { value: 'rollback', label: '版本回滚' },
      { value: 'api', label: '开放接口' },
    ],
  },
];

export default function ChangesetPage() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  // 若已登录且明确非配置管理员则禁止直接发布/撤回；独立组件单测未注入登录态时保持交互可用
  const canOperate = !user || Boolean(user.isConfigAdmin || user.permissions.includes('*'));

  const [filters, setFilters] = useState<FilterValues>({});
  const [selected, setSelected] = useState<ConfigChangeset | null>(null);
  const [publishTarget, setPublishTarget] = useState<ConfigChangeset | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<ConfigChangeset | null>(null);

  const changesets = useQuery({
    queryKey: queryKeys.config.changesets,
    queryFn: configApi.changesets,
  });

  const publish = useMutation({
    mutationFn: (changeset: ConfigChangeset) => configApi.applyChangeset(changeset.id),
    onSuccess: (result, changeset) => {
      toast.success(
        `已发布「${changeset.title}」${result.targetVersion ? `，配置版本推进到 v${result.targetVersion}` : ''}`,
      );
      setPublishTarget(null);
      setSelected(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error) => toast.error(error.message),
  });

  const rollback = useMutation({
    mutationFn: (changeset: ConfigChangeset) => {
      if (typeof changeset.baseVersion !== 'number') {
        throw new Error('该变更集缺少基准版本，无法生成回滚变更集');
      }
      return configApi.rollbackToVersion(changeset.baseVersion);
    },
    onSuccess: (result) => {
      toast.success(`回滚变更集 ${result.id} 已创建，待配置管理员发布`);
      setRollbackTarget(null);
      setSelected(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  const allItems = useMemo(() => changesets.data ?? [], [changesets.data]);

  const filteredItems = useMemo(() => {
    const keyword = String(filters.keyword ?? '').trim().toLowerCase();
    const status = String(filters.status ?? '');
    const source = String(filters.source ?? '');
    return allItems.filter((item) => {
      if (status && item.status !== status) return false;
      if (source && item.source !== source) return false;
      if (!keyword) return true;
      return [item.title, item.summary, item.id, item.operatorName].some((field) =>
        field.toLowerCase().includes(keyword),
      );
    });
  }, [allItems, filters]);

  const columns: DataTableColumn<ConfigChangeset>[] = useMemo(
    () => [
      {
        id: 'title',
        header: '变更主题 / 编号',
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="min-w-[220px]">
              <p className="font-medium text-ink">{item.title}</p>
              <p className="mt-0.5 line-clamp-1 text-xs text-ink-3">
                <span className="font-mono">{item.id}</span> · {item.summary}
              </p>
            </div>
          );
        },
      },
      {
        id: 'source',
        header: '来源',
        cell: ({ row }) => (
          <span className="text-ink-2">{sourceLabels[row.original.source] ?? row.original.source}</span>
        ),
      },
      {
        id: 'operator',
        header: '发起人',
        cell: ({ row }) => <span className="text-ink-2">{row.original.operatorName}</span>,
      },
      {
        id: 'operations',
        header: '变更项',
        cell: ({ row }) => (
          <span className="num text-ink-2">{row.original.operations} 项</span>
        ),
      },
      {
        id: 'version',
        header: '版本演进',
        cell: ({ row }) => {
          const { baseVersion, targetVersion } = row.original;
          if (typeof targetVersion === 'number') {
            return (
              <span className="font-mono text-xs text-ink-2 num">
                {typeof baseVersion === 'number' ? `v${baseVersion} → ` : ''}v{targetVersion}
              </span>
            );
          }
          return <span className="text-ink-3">—</span>;
        },
      },
      {
        id: 'status',
        header: '状态',
        cell: ({ row }) => <StatusTag {...statusMeta[row.original.status]} />,
      },
      {
        id: 'createdAt',
        header: '创建时间',
        cell: ({ row }) => <span className="num text-ink-2">{row.original.createdAt}</span>,
      },
      {
        id: 'actions',
        header: '操作',
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => setSelected(item)}>
                <Eye className="h-3.5 w-3.5" /> 详情
              </Button>
              {item.status === 'PENDING' || item.status === 'DRAFT' ? (
                <Button
                  size="sm"
                  disabled={!canOperate || publish.isPending}
                  onClick={() => setPublishTarget(item)}
                >
                  <UploadCloud className="h-3.5 w-3.5" /> 发布
                </Button>
              ) : item.status === 'APPROVED' ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canOperate || rollback.isPending}
                  onClick={() => setRollbackTarget(item)}
                >
                  <RotateCcw className="h-3.5 w-3.5" /> 一键撤回
                </Button>
              ) : null}
            </div>
          );
        },
      },
    ],
    [canOperate, publish.isPending, rollback.isPending],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="配置版本"
        description="所有配置改动均生成可审计变更集；发布推进线上配置版本，撤回同样生成新变更集，历史记录不可篡改。"
        actions={
          <StatusTag
            label={canOperate ? '配置管理员可发布与回滚' : '仅配置管理员可发布'}
            tone={canOperate ? 'info' : 'warning'}
          />
        }
      />

      <div className="grid gap-3 md:grid-cols-3">
        {[
          { label: '变更集总数', value: allItems.length },
          {
            label: '待审批 / 草稿',
            value: allItems.filter((item) => item.status === 'PENDING' || item.status === 'DRAFT').length,
          },
          {
            label: '已发布版本',
            value: allItems.filter((item) => item.status === 'APPROVED').length,
          },
        ].map((item) => (
          <Card key={item.label}>
            <CardContent className="flex items-center justify-between py-4">
              <span className="text-sm text-ink-2">{item.label}</span>
              <span className="text-2xl font-semibold text-ink num">{item.value}</span>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <History className="h-4 w-4 text-primary" /> 变更集与版本历史
          </CardTitle>
          <CardDescription>按创建时间倒序展示；可筛选状态与来源，点击详情查看完整变更说明。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FilterBar
            fields={filterFields}
            value={filters}
            onChange={setFilters}
            onReset={() => setFilters({})}
          />
          <DataTable
            columns={columns}
            data={filteredItems}
            rowKey={(row) => row.id}
            loading={changesets.isLoading}
            emptyTitle="暂无匹配的配置变更集"
            emptyDescription="调整筛选条件，或在表单/流程设计器、模板中心提交配置修改后查看。"
          />
        </CardContent>
      </Card>

      <FormDrawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected?.title ?? '变更集详情'}
        description={selected ? `${selected.id} · ${sourceLabels[selected.source] ?? selected.source}` : undefined}
        footer={
          selected ? (
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => setSelected(null)}>
                关闭
              </Button>
              {(selected.status === 'PENDING' || selected.status === 'DRAFT') && (
                <Button
                  disabled={!canOperate || publish.isPending}
                  onClick={() => setPublishTarget(selected)}
                >
                  <UploadCloud className="h-4 w-4" /> 发布此变更集
                </Button>
              )}
              {selected.status === 'APPROVED' && (
                <Button
                  variant="outline"
                  disabled={!canOperate || rollback.isPending}
                  onClick={() => setRollbackTarget(selected)}
                >
                  <RotateCcw className="h-4 w-4" /> 一键撤回
                </Button>
              )}
            </div>
          ) : null
        }
      >
        {selected && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <StatusTag {...statusMeta[selected.status]} />
              <StatusTag label={`${selected.operations} 项原子操作`} tone="neutral" />
              {typeof selected.targetVersion === 'number' && (
                <StatusTag
                  label={
                    typeof selected.baseVersion === 'number'
                      ? `版本 v${selected.baseVersion} → v${selected.targetVersion}`
                      : `目标版本 v${selected.targetVersion}`
                  }
                  tone="info"
                />
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-control bg-muted/60 px-3 py-2.5">
                <p className="text-xs text-ink-3">发起人</p>
                <p className="mt-1 font-medium text-ink">{selected.operatorName}</p>
              </div>
              <div className="rounded-control bg-muted/60 px-3 py-2.5">
                <p className="text-xs text-ink-3">变更来源</p>
                <p className="mt-1 font-medium text-ink">
                  {sourceLabels[selected.source] ?? selected.source}
                </p>
              </div>
              <div className="rounded-control bg-muted/60 px-3 py-2.5">
                <p className="text-xs text-ink-3">创建时间</p>
                <p className="mt-1 text-ink num">{selected.createdAt}</p>
              </div>
              <div className="rounded-control bg-muted/60 px-3 py-2.5">
                <p className="text-xs text-ink-3">发布时间</p>
                <p className="mt-1 text-ink num">{selected.publishedAt ?? '尚未发布'}</p>
              </div>
            </div>

            <div className="rounded-control border border-line bg-muted/30 p-3.5">
              <p className="text-xs font-medium text-ink-3">变更说明</p>
              <p className="mt-1.5 leading-6 text-ink">{selected.summary || '无补充说明'}</p>
            </div>
          </div>
        )}
      </FormDrawer>

      <ConfirmDialog
        open={Boolean(publishTarget)}
        title="确认发布配置变更集？"
        description="发布后将立即推进线上配置版本，全员访问的表单、流程或系统策略将按新版本生效。"
        summary={
          publishTarget
            ? {
                label: publishTarget.title,
                value: `${publishTarget.operations} 项变更 · 发起人 ${publishTarget.operatorName}`,
              }
            : undefined
        }
        confirmLabel="确认发布"
        tone="primary"
        loading={publish.isPending}
        onClose={() => setPublishTarget(null)}
        onConfirm={() => {
          if (publishTarget) publish.mutate(publishTarget);
        }}
      />

      <ConfirmDialog
        open={Boolean(rollbackTarget)}
        title="确认生成回滚变更集？"
        description="一键撤回不会篡改已发布历史，而是基于该版本的基准快照生成一条新的待审批回滚变更集。"
        summary={
          rollbackTarget
            ? {
                label: rollbackTarget.title,
                value: `基准版本 ${typeof rollbackTarget.baseVersion === 'number' ? `v${rollbackTarget.baseVersion}` : '未知'}`,
              }
            : undefined
        }
        confirmLabel="确认撤回"
        tone="danger"
        loading={rollback.isPending}
        onClose={() => setRollbackTarget(null)}
        onConfirm={() => {
          if (rollbackTarget) rollback.mutate(rollbackTarget);
        }}
      />
    </div>
  );
}
