import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, Link2, QrCode, Smartphone } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { systemApi } from '@/features/system/api';
import { notificationsApi } from '@/features/notifications/api';
import { workspaceApi } from '@/features/workspace/api';
import { queryKeys } from '@/lib/query';

export default function ChannelsPage() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: queryKeys.system.settings, queryFn: systemApi.settings });
  const dashboard = useQuery({ queryKey: queryKeys.dashboard, queryFn: workspaceApi.dashboard });
  const robots = useQuery({
    queryKey: queryKeys.notifications.robots,
    queryFn: notificationsApi.robots,
    retry: false,
  });
  const robotDeliveries = useQuery({
    queryKey: queryKeys.notifications.robotDeliveries({ limit: 10 }),
    queryFn: () => notificationsApi.robotDeliveries({ limit: 10 }),
    retry: false,
  });

  const bind = useMutation({
    mutationFn: workspaceApi.bindChannel,
    onSuccess: () => {
      toast.success('微信通道已绑定');
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="通道与绑定"
        description="OpenClaw 只借用微信接入能力，账号、权限、会话映射与 H5 短链都由 Atlas 自己管理。"
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        <Card>
          <CardHeader>
            <CardTitle>通道状态</CardTitle>
            <CardDescription>短信、邮件、企业微信按 P1 排期逐步接入。</CardDescription>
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
                  <StatusTag
                    label={channel.status}
                    tone={channel.enabled ? 'success' : 'neutral'}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!channel.enabled || channel.code !== 'wechat_clawbot'}
                    onClick={() => bind.mutate()}
                  >
                    测试
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <QrCode className="h-4 w-4" /> 微信扫码绑定
            </CardTitle>
            <CardDescription>
              OpenClaw Gateway 与 @tencent-weixin/openclaw-weixin 跟随上游最新稳定版。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid aspect-square w-full max-w-[220px] place-items-center rounded-card border border-dashed border-line bg-muted">
              <div className="text-center text-ink-3">
                <QrCode className="mx-auto h-20 w-20" />
                <p className="mt-2 text-xs">演示环境二维码占位</p>
              </div>
            </div>
            <div className="rounded-control bg-muted px-3 py-2 text-xs leading-6 text-ink-2">
              当前状态：
              {dashboard.data?.channelBinding.bound
                ? `已绑定 ${dashboard.data.channelBinding.channel}`
                : '未绑定'}
            </div>
            <Button className="w-full" disabled={bind.isPending} onClick={() => bind.mutate()}>
              <Link2 className="h-4 w-4" /> {bind.isPending ? '正在绑定…' : '模拟扫码绑定'}
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>群机器人通道</CardTitle>
          <CardDescription>
            企业微信群机器人、钉钉群机器人与自定义 Webhook 通过配置变更集注册与发布，支持
            SSRF 外发校验、失败退避重试与投递日志查看。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {(robots.data ?? []).length === 0 ? (
            <p className="text-sm text-ink-3">尚未配置群机器人；可通过配置变更集提交 notify.robot.upsert。</p>
          ) : (
            <div className="space-y-2">
              {(robots.data ?? []).map((robot) => (
                <div
                  key={robot.code}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2"
                >
                  <div>
                    <p className="text-sm font-medium text-ink">{robot.name}</p>
                    <p className="font-mono text-[11px] text-ink-3">
                      {robot.code} · {robot.channelType} ·{' '}
                      {robot.categories.length > 0 ? robot.categories.join('/') : '全部分类'}
                      {robot.hasSecret ? ' · 已配置签名密钥' : ''}
                    </p>
                  </div>
                  <StatusTag label={robot.enabled ? 'enabled' : 'disabled'} tone={robot.enabled ? 'success' : 'neutral'} />
                </div>
              ))}
            </div>
          )}
          {(robotDeliveries.data ?? []).length > 0 ? (
            <div className="space-y-1">
              <p className="text-xs font-medium text-ink-2">最近投递日志</p>
              {(robotDeliveries.data ?? []).map((delivery) => (
                <div
                  key={delivery.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-muted px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-ink">{delivery.title}</p>
                    <p className="text-ink-3">
                      {delivery.robotName} · 第 {delivery.attemptCount}/{delivery.maxAttempts} 次
                      {delivery.errorMessage ? ` · ${delivery.errorMessage}` : ''}
                    </p>
                  </div>
                  <StatusTag
                    label={delivery.status}
                    tone={
                      delivery.status === 'sent'
                        ? 'success'
                        : delivery.status === 'failed'
                          ? 'danger'
                          : 'neutral'
                    }
                  />
                </div>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Smartphone className="h-4 w-4" /> 移动端入口
          </CardTitle>
          <CardDescription>
            小程序排期最后；当前优先用 OpenClaw 微信扫码 + H5 短链承接审批。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm leading-6 text-ink-2">
            H5 示例：
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">/h5/claw-demo-token</code>
            <br />
            真实环境由服务端签发 5 分钟一次性令牌，令牌只绑定单条待办。
          </div>
          <Button
            variant="outline"
            onClick={() => window.open('/h5/claw-demo-token', '_blank', 'noopener')}
          >
            <ExternalLink className="h-4 w-4" /> 打开 H5 详情
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
