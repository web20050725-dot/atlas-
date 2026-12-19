import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Activity,
  Bot,
  ExternalLink,
  Eye,
  Link2,
  QrCode,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import {
  Button,
  DataTable,
  FormDrawer,
  PageHeader,
  StatusTag,
  type DataTableColumn,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  notificationsApi,
  type NotificationCategory,
  type RobotDeliveryView,
  type RobotView,
} from '@/features/notifications/api';
import { systemApi } from '@/features/system/api';
import { workspaceApi } from '@/features/workspace/api';
import { queryKeys } from '@/lib/query';

const ROBOT_TYPE_LABELS: Record<RobotView['channelType'], string> = {
  wecom: '企业微信群机器人',
  dingtalk: '钉钉群机器人',
  webhook: '自定义 Webhook',
};

const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  todo: '待办提醒',
  flow: '审批动态',
  record: '单据变更',
  guide: '引导助手',
  system: '系统通知',
};

const DELIVERY_STATUS_META: Record<
  RobotDeliveryView['status'],
  { label: string; tone: 'success' | 'danger' | 'warning' | 'neutral' }
> = {
  sent: { label: '已送达', tone: 'success' },
  failed: { label: '投递失败', tone: 'danger' },
  pending: { label: '待投递', tone: 'warning' },
  skipped: { label: '已跳过', tone: 'neutral' },
};

const isMockMode = import.meta.env.VITE_USE_MOCK === 'true';

export default function ChannelsPage() {
  const queryClient = useQueryClient();
  const [testingCode, setTestingCode] = useState<string | null>(null);
  const [selectedRobot, setSelectedRobot] = useState<RobotView | null>(null);

  const settings = useQuery({ queryKey: queryKeys.system.settings, queryFn: systemApi.settings });
  const dashboard = useQuery({ queryKey: queryKeys.dashboard, queryFn: workspaceApi.dashboard });
  const robots = useQuery({
    queryKey: queryKeys.notifications.robots,
    queryFn: notificationsApi.robots,
    retry: false,
  });
  const robotDeliveries = useQuery({
    queryKey: queryKeys.notifications.robotDeliveries({ limit: 20 }),
    queryFn: () => notificationsApi.robotDeliveries({ limit: 20 }),
    retry: false,
  });

  const bind = useMutation({
    mutationFn: workspaceApi.bindChannel,
    onSuccess: () => {
      toast.success('微信消息通道已完成绑定');
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.settings });
    },
    onError: (error) => toast.error(error.message),
  });

  /** 检测通道连接状态（刷新服务端实时通道状态，不再误触发扫码绑定） */
  const handleCheckChannel = async (code: string, name: string) => {
    setTestingCode(code);
    try {
      const latest = await queryClient.fetchQuery({
        queryKey: queryKeys.system.settings,
        queryFn: systemApi.settings,
        staleTime: 0,
      });
      const target = (latest.channels ?? []).find((item) => item.code === code);
      if (target?.enabled) {
        toast.success(`「${name}」通道状态正常：${target.status}`);
      } else {
        toast.info(`「${name}」当前未启用或尚未连接`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '通道状态检测失败');
    } finally {
      setTestingCode(null);
    }
  };

  const deliveryColumns: DataTableColumn<RobotDeliveryView>[] = useMemo(
    () => [
      {
        id: 'title',
        header: '推送消息标题',
        cell: ({ row }) => (
          <div className="min-w-[200px]">
            <p className="font-medium text-ink">{row.original.title}</p>
            {row.original.errorMessage && (
              <p className="mt-0.5 text-xs text-danger">{row.original.errorMessage}</p>
            )}
          </div>
        ),
      },
      {
        id: 'robotName',
        header: '目标机器人',
        cell: ({ row }) => <span className="text-ink-2">{row.original.robotName}</span>,
      },
      {
        id: 'category',
        header: '消息分类',
        cell: ({ row }) => {
          const cat = row.original.category as NotificationCategory;
          return <span className="text-ink-2">{CATEGORY_LABELS[cat] ?? row.original.category}</span>;
        },
      },
      {
        id: 'attempts',
        header: '投递次数',
        cell: ({ row }) => (
          <span className="num text-ink-2">
            {row.original.attemptCount} / {row.original.maxAttempts}
          </span>
        ),
      },
      {
        id: 'status',
        header: '投递状态',
        cell: ({ row }) => {
          const meta = DELIVERY_STATUS_META[row.original.status] ?? {
            label: row.original.status,
            tone: 'neutral' as const,
          };
          return <StatusTag label={meta.label} tone={meta.tone} />;
        },
      },
    ],
    [],
  );

  const selectedRobotDeliveries = useMemo(() => {
    if (!selectedRobot) return [];
    return (robotDeliveries.data ?? []).filter((item) => item.robotCode === selectedRobot.code);
  }, [robotDeliveries.data, selectedRobot]);

  const channelList = settings.data?.channels ?? [];
  const robotList = robots.data ?? [];
  const deliveryList = robotDeliveries.data ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="通道与绑定"
        description="统一管理微信接入、群机器人推送与移动端快捷审批入口；所有消息均遵循 Atlas 账号权限与数据范围。"
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-primary" /> 基础消息通道
            </CardTitle>
            <CardDescription>查看企业已启用的即时消息、通知网关状态并随时进行连通自检。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {channelList.length === 0 ? (
              <p className="py-4 text-sm text-ink-3">暂未检测到已配置的基础消息通道。</p>
            ) : (
              channelList.map((channel) => (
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
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={testingCode === channel.code}
                      onClick={() => void handleCheckChannel(channel.code, channel.name)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {testingCode === channel.code ? '检测中…' : '检测连通'}
                    </Button>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <QrCode className="h-4 w-4 text-primary" /> 微信扫码绑定
            </CardTitle>
            <CardDescription>
              通过 OpenClaw 微信网关安全绑定个人账号，直接在微信接收待办提醒与审批卡片。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="mx-auto grid aspect-square w-full max-w-[200px] place-items-center rounded-card border border-dashed border-line bg-muted/50">
              <div className="px-4 text-center text-ink-3">
                <QrCode className="mx-auto h-16 w-16 text-ink-2" />
                <p className="mt-2 text-xs leading-5">
                  {dashboard.data?.channelBinding.bound
                    ? '已完成微信账号绑定'
                    : '请点击下方发起绑定流程'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between rounded-control bg-muted/60 px-3 py-2 text-xs text-ink-2">
              <span>当前绑定状态</span>
              <StatusTag
                label={
                  dashboard.data?.channelBinding.bound
                    ? `已绑定 · ${dashboard.data.channelBinding.channel}`
                    : '未绑定'
                }
                tone={dashboard.data?.channelBinding.bound ? 'success' : 'neutral'}
              />
            </div>
            <Button className="w-full" disabled={bind.isPending} onClick={() => bind.mutate()}>
              <Link2 className="h-4 w-4" />
              {bind.isPending
                ? '正在绑定…'
                : dashboard.data?.channelBinding.bound
                  ? '重新绑定微信通道'
                  : isMockMode
                    ? '一键绑定微信通道（体验）'
                    : '扫码授权绑定微信'}
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-primary" /> 群机器人推送与投递日志
          </CardTitle>
          <CardDescription>
            支持企业微信、钉钉及自定义 Webhook 群机器人；出站请求统一经过安全域校验并自动失败重试。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {robotList.length === 0 ? (
            <div className="rounded-control border border-dashed border-line bg-muted/30 px-4 py-5 text-sm text-ink-3">
              尚未配置群机器人；管理员可在「配置版本」中通过变更集新增机器人配置并审核发布。
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {robotList.map((robot) => (
                <div
                  key={robot.code}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3.5 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-medium text-ink">{robot.name}</p>
                      <StatusTag
                        label={robot.enabled ? '已启用' : '已停用'}
                        tone={robot.enabled ? 'success' : 'neutral'}
                      />
                    </div>
                    <p className="mt-1 text-xs text-ink-3">
                      {ROBOT_TYPE_LABELS[robot.channelType] ?? robot.channelType} ·{' '}
                      {robot.categories.length > 0
                        ? robot.categories.map((cat) => CATEGORY_LABELS[cat] ?? cat).join('、')
                        : '订阅全部分类'}
                      {robot.hasSecret ? ' · 已配签名密钥' : ''}
                    </p>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedRobot(robot)}>
                    <Eye className="h-3.5 w-3.5" /> 配置详情
                  </Button>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <p className="text-sm font-medium text-ink">最近投递日志</p>
            <DataTable
              columns={deliveryColumns}
              data={deliveryList}
              rowKey={(row) => row.id}
              loading={robotDeliveries.isLoading}
              emptyTitle="暂无机器人投递记录"
              emptyDescription="配置并启用群机器人后，触发审批或提醒消息的投递明细将展示在这里。"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-primary" /> 移动端快捷审批入口
          </CardTitle>
          <CardDescription>
            通过微信消息推送的一次性安全短链直达移动端审批页面，无需安装额外客户端。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm leading-6 text-ink-2">
            短链安全机制：服务端为每条待办动态签发 5 分钟一次性访问令牌，仅绑定单条待办与当前审批人。
          </div>
          <Button
            variant="outline"
            onClick={() => window.open('/h5/claw-demo-token', '_blank', 'noopener')}
          >
            <ExternalLink className="h-4 w-4" /> 预览移动端审批页
          </Button>
        </CardContent>
      </Card>

      <FormDrawer
        open={Boolean(selectedRobot)}
        onClose={() => setSelectedRobot(null)}
        title={selectedRobot?.name ?? '群机器人配置详情'}
        description={
          selectedRobot
            ? `${ROBOT_TYPE_LABELS[selectedRobot.channelType] ?? selectedRobot.channelType} · 标识 ${selectedRobot.code}`
            : undefined
        }
        footer={
          <Button variant="outline" onClick={() => setSelectedRobot(null)}>
            关闭
          </Button>
        }
      >
        {selectedRobot && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <StatusTag
                label={selectedRobot.enabled ? '已启用' : '已停用'}
                tone={selectedRobot.enabled ? 'success' : 'neutral'}
              />
              <StatusTag
                label={selectedRobot.hasWebhookUrl ? 'Webhook 地址已配置' : '缺少 Webhook 地址'}
                tone={selectedRobot.hasWebhookUrl ? 'info' : 'warning'}
              />
              <StatusTag
                label={selectedRobot.hasSecret ? '已启用签名验签' : '未配置签名密钥'}
                tone={selectedRobot.hasSecret ? 'success' : 'neutral'}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-control bg-muted/60 px-3 py-2.5">
                <p className="text-xs text-ink-3">机器人编码</p>
                <p className="mt-1 font-mono text-sm text-ink">{selectedRobot.code}</p>
              </div>
              <div className="rounded-control bg-muted/60 px-3 py-2.5">
                <p className="text-xs text-ink-3">订阅消息分类</p>
                <p className="mt-1 text-ink">
                  {selectedRobot.categories.length > 0
                    ? selectedRobot.categories.map((cat) => CATEGORY_LABELS[cat] ?? cat).join('、')
                    : '全部分类'}
                </p>
              </div>
            </div>

            {selectedRobot.description && (
              <div className="rounded-control border border-line bg-muted/30 p-3">
                <p className="text-xs text-ink-3">说明</p>
                <p className="mt-1 leading-6 text-ink">{selectedRobot.description}</p>
              </div>
            )}

            <div className="space-y-2">
              <p className="text-sm font-medium text-ink">
                该机器人最近投递（{selectedRobotDeliveries.length}）
              </p>
              {selectedRobotDeliveries.length === 0 ? (
                <p className="text-xs text-ink-3">暂无该机器人的投递记录。</p>
              ) : (
                <div className="space-y-2">
                  {selectedRobotDeliveries.slice(0, 5).map((item) => {
                    const meta = DELIVERY_STATUS_META[item.status] ?? {
                      label: item.status,
                      tone: 'neutral' as const,
                    };
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2 text-xs"
                      >
                        <span className="truncate font-medium text-ink">{item.title}</span>
                        <StatusTag label={meta.label} tone={meta.tone} />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </FormDrawer>
    </div>
  );
}
