import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { History, RotateCcw, UploadCloud } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { queryKeys } from '@/lib/query';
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
  template: '模板',
  agent: '智能体',
  api: 'API',
  rollback: '回滚',
};

export default function ChangesetPage() {
  const queryClient = useQueryClient();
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
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="配置版本"
        description="所有配置改动都形成变更集；发布推进配置版本，撤回也生成新的变更集，历史不可篡改。"
        actions={<StatusTag label="仅配置管理员可发布" tone="warning" />}
      />

      <div className="grid gap-3 md:grid-cols-3">
        {[
          { label: '变更集总数', value: changesets.data?.length ?? 0 },
          {
            label: '待审批',
            value: (changesets.data ?? []).filter((item) => item.status === 'PENDING').length,
          },
          {
            label: '已发布',
            value: (changesets.data ?? []).filter((item) => item.status === 'APPROVED').length,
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
            <History className="h-4 w-4" /> 版本历史
          </CardTitle>
          <CardDescription>按创建时间倒序；发布与撤回操作都会留下新记录。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {(changesets.data ?? []).map((changeset) => (
            <div key={changeset.id} className="rounded-control border border-line p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-ink">{changeset.title}</p>
                  <p className="mt-1 text-xs text-ink-3">
                    {changeset.id} · {sourceLabels[changeset.source]} · {changeset.operatorName} ·{' '}
                    {changeset.createdAt} · {changeset.operations} 个操作
                  </p>
                </div>
                <StatusTag {...statusMeta[changeset.status]} />
              </div>
              <p className="mt-2 text-xs leading-5 text-ink-2">{changeset.summary}</p>
              <div className="mt-2 flex flex-wrap justify-end gap-2">
                {changeset.status === 'PENDING' || changeset.status === 'DRAFT' ? (
                  <Button
                    size="sm"
                    disabled={publish.isPending}
                    onClick={() => publish.mutate(changeset)}
                  >
                    <UploadCloud className="h-3.5 w-3.5" /> 发布
                  </Button>
                ) : changeset.status === 'APPROVED' ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={rollback.isPending}
                    onClick={() => rollback.mutate(changeset)}
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> 一键撤回
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
