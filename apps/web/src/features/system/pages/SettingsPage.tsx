import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Database, KeyRound, Server } from 'lucide-react';
import { Button, FormField, Input, Modal, PageHeader, StatusTag } from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { operationsApi, systemApi } from '@/features/system/api';
import { ModelGatewayCard } from '@/features/system/components/ModelGatewayCard';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

export default function SettingsPage() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user);
  const settings = useQuery({ queryKey: queryKeys.system.settings, queryFn: systemApi.settings });

  const [retentionModalOpen, setRetentionModalOpen] = useState(false);
  const [backupSchedule, setBackupSchedule] = useState('03:00');
  const [retentionDays, setRetentionDays] = useState('14');

  const openRetentionModal = () => {
    const current = settings.data?.dataRetentionDays;
    setRetentionDays(String(current && current > 0 ? current : 14));
    setBackupSchedule('03:00');
    setRetentionModalOpen(true);
  };

  const save = useMutation({
    mutationFn: () => {
      const parsedRetention = Math.round(Number(retentionDays));
      if (!Number.isFinite(parsedRetention) || parsedRetention < 1 || parsedRetention > 365) {
        throw new Error('备份保留数量须为 1 至 365 之间的整数');
      }
      if (!/^\d{2}:\d{2}$/.test(backupSchedule.trim())) {
        throw new Error('自动备份时间请按 HH:mm 格式填写，例如 03:00');
      }
      return operationsApi.updateBackupSettings({
        schedule: backupSchedule.trim(),
        retention: parsedRetention,
      });
    },
    onSuccess: (result) => {
      toast.success(
        `备份策略变更集 ${result.changeset?.id ?? ''} 已创建，配置管理员发布后生效`,
      );
      setRetentionModalOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.changesets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.settings });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="系统设置"
        description="租户、部署、数据保留与安全策略集中展示；修改统一生成变更集，审核发布后生效。"
        actions={
          <Button onClick={openRetentionModal}>
            <Database className="h-4 w-4" /> 调整备份与保留策略
          </Button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Server className="h-4 w-4 text-primary" /> 租户与部署
            </CardTitle>
            <CardDescription>当前实例的核心身份与运行版本信息</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {[
              ['租户名称', settings.data?.tenantName],
              ['发行版本', settings.data?.edition],
              ['部署方式', settings.data?.deployment],
              ['当前配置版本', user ? `v${user.configVersion}` : '—'],
            ].map(([label, value]) => (
              <div
                key={label}
                className="flex items-center justify-between border-b border-line pb-2 last:border-0 last:pb-0"
              >
                <span className="text-ink-3">{label}</span>
                <span className="font-medium text-ink num">{value ?? '—'}</span>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" /> 安全与数据保留策略
            </CardTitle>
            <CardDescription>账号密码强度与自动备份保留周期</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="rounded-control bg-muted/60 p-3">
              <p className="text-xs text-ink-3">密码策略</p>
              <p className="mt-1 leading-6 text-ink">{settings.data?.passwordPolicy ?? '—'}</p>
            </div>
            <div className="rounded-control bg-muted/60 p-3">
              <p className="text-xs text-ink-3">自动备份保留份数（每日 1 份）</p>
              <p className="mt-1 text-2xl font-semibold text-ink num">
                {settings.data?.dataRetentionDays ?? 0}{' '}
                <span className="text-sm font-normal text-ink-2">份 / 天</span>
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      <ModelGatewayCard />

      <Card>
        <CardHeader>
          <CardTitle>通知与基础服务通道</CardTitle>
          <CardDescription>通道只负责消息触达，业务权限与数据范围统一由 Atlas 内核鉴权。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {(settings.data?.channels ?? []).length === 0 ? (
            <p className="py-3 text-sm text-ink-3">当前暂无已接入的基础服务通道。</p>
          ) : (
            (settings.data?.channels ?? []).map((channel) => (
              <div
                key={channel.code}
                className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3.5 py-2.5"
              >
                <div>
                  <p className="text-sm font-medium text-ink">{channel.name}</p>
                  <p className="font-mono text-xs text-ink-3">{channel.code}</p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusTag
                    label={channel.status}
                    tone={channel.enabled ? 'success' : 'neutral'}
                  />
                  <StatusTag
                    label={channel.enabled ? '已启用' : '未启用'}
                    tone={channel.enabled ? 'info' : 'neutral'}
                  />
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Modal
        open={retentionModalOpen}
        onClose={() => setRetentionModalOpen(false)}
        width="sm"
        title="调整备份与数据保留策略"
        description="修改后将生成配置变更集，由配置管理员在「配置版本」审核发布后正式生效。"
        footer={
          <>
            <Button variant="outline" onClick={() => setRetentionModalOpen(false)}>
              取消
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? '提交中…' : '生成变更集'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="每日自动备份时间" required hint="24 小时制（HH:mm），建议设在凌晨业务低峰">
            <Input
              value={backupSchedule}
              onChange={(event) => setBackupSchedule(event.target.value)}
              placeholder="03:00"
            />
          </FormField>
          <FormField label="备份保留份数 / 天数" required hint="可填写 1 至 365 份（默认保留最近 14 份）">
            <Input
              type="number"
              min={1}
              max={365}
              value={retentionDays}
              onChange={(event) => setRetentionDays(event.target.value)}
              placeholder="14"
            />
          </FormField>
        </div>
      </Modal>
    </div>
  );
}
