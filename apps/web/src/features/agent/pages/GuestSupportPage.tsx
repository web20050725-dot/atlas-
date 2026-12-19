import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Headphones, KeyRound, RefreshCw, Save, ShieldAlert } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  DataTable,
  FormField,
  Input,
  PageHeader,
  StatusTag,
  Switch,
  Textarea,
  type DataTableColumn,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { agentApi, type GuestSupportStats } from '@/features/agent/api';
import { queryKeys } from '@/lib/query';

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

export default function GuestSupportPage() {
  const queryClient = useQueryClient();
  const config = useQuery({ queryKey: queryKeys.agent.guestConfig, queryFn: agentApi.guestConfig });
  const stats = useQuery({ queryKey: queryKeys.agent.guestStats, queryFn: agentApi.guestStats });

  const [enabled, setEnabled] = useState(false);
  const [title, setTitle] = useState('在线客服');
  const [welcome, setWelcome] = useState('您好，我是 Atlas 在线客服，请问有什么可以帮您？');
  const [rateLimitRpm, setRateLimitRpm] = useState(20);
  const [blockedWords, setBlockedWords] = useState('');
  const [rotateConfirmOpen, setRotateConfirmOpen] = useState(false);

  useEffect(() => {
    const data = config.data;
    if (!data) return;
    setEnabled(data.enabled);
    setTitle(data.title);
    setWelcome(data.welcome);
    setRateLimitRpm(data.rateLimitRpm);
    setBlockedWords(data.blockedWords.join('\n'));
  }, [config.data]);

  const save = useMutation({
    mutationFn: () =>
      agentApi.updateGuestConfig({
        enabled,
        title: title.trim(),
        welcome: welcome.trim(),
        rateLimitRpm,
        blockedWords: blockedWords
          .split(/[\n,，]/)
          .map((word) => word.trim())
          .filter(Boolean),
      }),
    onSuccess: (data) => {
      toast.success(data.enabled ? '访客客服已保存并开启' : '访客客服配置已保存（当前关闭）');
      void queryClient.invalidateQueries({ queryKey: queryKeys.agent.guestConfig });
      void queryClient.invalidateQueries({ queryKey: queryKeys.agent.guestStats });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const rotate = useMutation({
    mutationFn: () => agentApi.rotateGuestKey(),
    onSuccess: () => {
      toast.success('分享密钥已轮换，旧链接立即失效');
      setRotateConfirmOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.agent.guestConfig });
      void queryClient.invalidateQueries({ queryKey: queryKeys.agent.guestStats });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const shareKey = config.data?.shareKey ?? stats.data?.shareKey ?? '';
  const shareUrl = shareKey ? `${window.location.origin}/guest-support/${shareKey}` : '';
  const copyShareUrl = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success('已复制访客客服链接');
    } catch {
      toast.error('复制失败，请手动复制链接');
    }
  };

  const logColumns: Array<DataTableColumn<GuestSupportStats['recent'][number]>> = [
    {
      id: 'question',
      header: '访客提问',
      cell: ({ row }) => (
        <div className="min-w-[220px]">
          <p className="font-medium text-ink">{row.original.question}</p>
          {row.original.answer && (
            <p className="mt-0.5 line-clamp-2 text-xs text-ink-3">{row.original.answer}</p>
          )}
        </div>
      ),
    },
    {
      id: 'result',
      header: '处理结果',
      cell: ({ row }) =>
        row.original.blocked ? (
          <StatusTag label={`拦截：${row.original.blockReason ?? '风控'}`} tone="danger" />
        ) : (
          <StatusTag label={`命中 ${row.original.hitCount} 条资料`} tone="success" />
        ),
    },
    {
      id: 'createdAt',
      header: '时间',
      cell: ({ row }) => <span className="num text-xs text-ink-3">{formatTime(row.original.createdAt)}</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="访客 AI 客服"
        description="对外公开免登录客服：仅检索公开资料空间，内置频控与敏感词守卫并自动统计问答日志。"
        actions={
          <div className="flex items-center gap-2">
            <StatusTag
              label={config.data?.enabled ? '已开启' : '未开启'}
              tone={config.data?.enabled ? 'success' : 'neutral'}
            />
            <Button
              variant="outline"
              disabled={rotate.isPending}
              onClick={() => setRotateConfirmOpen(true)}
            >
              <KeyRound className="h-4 w-4" /> 轮换分享链接
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-muted/45 px-4 py-3 text-xs leading-6 text-ink-2">
        <ShieldAlert className="h-4 w-4 shrink-0 text-primary" />
        访客仅能检索公开对外分类的资料；内部人事、财务等受限文档不会出现在索引、引用或回答中。
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.05fr_0.95fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Headphones className="h-4 w-4 text-primary" /> 客服配置
            </CardTitle>
            <CardDescription>关闭后公开页不可访问；命中敏感词的提问将被拦截并记入日志。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between rounded-xl border border-line bg-muted/45 px-4 py-3">
              <div>
                <p className="text-[13px] font-medium text-ink">启用对外访客客服</p>
                <p className="text-xs text-ink-3">开启后访客可通过右侧公开链接免登录咨询</p>
              </div>
              <Switch checked={enabled} onChange={setEnabled} />
            </div>

            <FormField label="客服标题">
              <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} />
            </FormField>

            <FormField label="欢迎语">
              <Textarea value={welcome} onChange={(e) => setWelcome(e.target.value)} rows={2} maxLength={300} />
            </FormField>

            <FormField label="单访客频控上限（次 / 分钟）" hint="范围 1 ~ 120">
              <Input
                type="number"
                min={1}
                max={120}
                className="num w-36"
                value={rateLimitRpm}
                onChange={(e) => setRateLimitRpm(Math.min(120, Math.max(1, Number(e.target.value) || 1)))}
              />
            </FormField>

            <FormField label="敏感词列表" hint="每行一个或用逗号分隔">
              <Textarea
                value={blockedWords}
                onChange={(e) => setBlockedWords(e.target.value)}
                rows={3}
                placeholder={'银行卡号\n内部薪酬'}
              />
            </FormField>

            <div className="flex flex-wrap items-center gap-3">
              <Button disabled={save.isPending} onClick={() => save.mutate()}>
                <Save className="h-4 w-4" /> {save.isPending ? '保存中…' : '保存配置'}
              </Button>
              {config.data?.updatedAt && (
                <span className="num text-xs text-ink-3">最近更新：{formatTime(config.data.updatedAt)}</span>
              )}
            </div>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>公开分享链接</CardTitle>
              <CardDescription>访客免登录打开；轮换密钥后旧链接将立即失效。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2.5">
              <div className="flex items-center gap-2 rounded-control border border-line bg-muted/50 px-3 py-2">
                <span className="num min-w-0 flex-1 truncate text-xs text-ink-2" title={shareUrl}>
                  {shareUrl || '正在生成分享链接…'}
                </span>
                <Button variant="outline" size="sm" disabled={!shareUrl} onClick={() => void copyShareUrl()}>
                  <Copy className="h-3.5 w-3.5" /> 复制
                </Button>
              </div>
              <p className="text-xs text-ink-3">
                如需更新客服知识内容，请前往知识库上传文档至公开对外空间。
              </p>
            </CardContent>
          </Card>

          <div className="grid grid-cols-3 gap-3">
            {[
              { label: '累计提问', value: stats.data?.total ?? 0 },
              { label: '今日提问', value: stats.data?.today ?? 0 },
              { label: '累计拦截', value: stats.data?.blocked ?? 0 },
            ].map((item) => (
              <Card key={item.label}>
                <CardContent className="p-4">
                  <p className="text-xs text-ink-3">{item.label}</p>
                  <p className="num mt-1 text-2xl font-semibold text-ink">{item.value}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>近 7 天访客提问</CardTitle>
                <CardDescription>被频控或敏感词拦截的请求同步计入统计。</CardDescription>
              </div>
              <Button variant="ghost" size="sm" onClick={() => void stats.refetch()}>
                <RefreshCw className="h-3.5 w-3.5" /> 刷新
              </Button>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs">
              {(stats.data?.last7Days ?? []).length === 0 && <p className="text-ink-3">暂无访客提问记录。</p>}
              {(stats.data?.last7Days ?? []).map((item) => (
                <div
                  key={item.date}
                  className="flex items-center justify-between rounded-control border border-line px-3 py-2"
                >
                  <span className="num text-ink-2">{item.date}</span>
                  <span className="num text-ink">
                    {item.count} 次{item.blocked > 0 ? ` · 拦截 ${item.blocked}` : ''}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>

      <div className="space-y-2.5">
        <h3 className="text-[15px] font-semibold text-ink">近期访客问答日志</h3>
        <DataTable
          columns={logColumns}
          data={stats.data?.recent ?? []}
          rowKey={(row) => row.id}
          loading={stats.isLoading}
          emptyTitle="暂无访客问答日志"
          emptyDescription="对外链接收到访客咨询后将自动记录在此。"
        />
      </div>

      {/* 轮换分享链接确认弹窗 */}
      <ConfirmDialog
        open={rotateConfirmOpen}
        title="确认轮换访客分享链接"
        description="轮换后系统会生成全新访问链接，旧链接将立即失效，已对外发布的二维码或官网入口需同步更新。"
        tone="danger"
        confirmLabel="确认轮换"
        loading={rotate.isPending}
        onClose={() => setRotateConfirmOpen(false)}
        onConfirm={() => rotate.mutate()}
      />
    </div>
  );
}
