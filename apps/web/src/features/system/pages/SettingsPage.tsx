import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Database, KeyRound, Server } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { configApi } from '@/features/config/api';
import { systemApi } from '@/features/system/api';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

export default function SettingsPage() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const settings = useQuery({ queryKey: queryKeys.system.settings, queryFn: systemApi.settings });

  const save = useMutation({
    mutationFn: () =>
      configApi.createChangeset({
        title: '系统设置：调整数据保留策略',
        operations: [
          {
            type: 'update',
            resource: 'system.settings',
            payload: { dataRetentionDays: 1825 },
          },
        ],
        autoApply: false,
      }),
    onSuccess: (result) => {
      toast.success(`变更集 ${result.id} 已创建`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="系统设置"
        description="租户、部署、数据保留与安全策略集中展示；修改统一落变更集，不直接写库。"
        actions={
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            <Database className="h-4 w-4" /> 调整数据保留期
          </Button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Server className="h-4 w-4" /> 租户与部署
            </CardTitle>
            <CardDescription>当前实例的核心身份信息</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {[
              ['租户名称', settings.data?.tenantName],
              ['版本', settings.data?.edition],
              ['部署方式', settings.data?.deployment],
              ['配置版本', user ? `v${user.configVersion}` : '—'],
            ].map(([label, value]) => (
              <div
                key={label}
                className="flex items-center justify-between border-b border-line pb-2 last:border-0 last:pb-0"
              >
                <span className="text-ink-3">{label}</span>
                <span className="text-ink">{value ?? '—'}</span>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4" /> 安全策略
            </CardTitle>
            <CardDescription>密码、会话与数据保留</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="rounded-control bg-muted p-3">
              <p className="text-xs text-ink-3">密码策略</p>
              <p className="mt-1 leading-6 text-ink">{settings.data?.passwordPolicy ?? '—'}</p>
            </div>
            <div className="rounded-control bg-muted p-3">
              <p className="text-xs text-ink-3">数据保留</p>
              <p className="mt-1 text-2xl font-semibold text-ink num">
                {settings.data?.dataRetentionDays ?? 0}{' '}
                <span className="text-sm font-normal text-ink-2">天</span>
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>通知与基础服务通道</CardTitle>
          <CardDescription>通道只负责送达，业务权限与数据范围仍在 Atlas 内核判断。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {(settings.data?.channels ?? []).map((channel) => (
            <div
              key={channel.code}
              className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2"
            >
              <div>
                <p className="text-sm font-medium text-ink">{channel.name}</p>
                <p className="font-mono text-[11px] text-ink-3">{channel.code}</p>
              </div>
              <div className="flex items-center gap-2">
                <StatusTag label={channel.status} tone={channel.enabled ? 'success' : 'neutral'} />
                <span className="text-xs text-ink-3">{channel.enabled ? '已启用' : '未启用'}</span>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
