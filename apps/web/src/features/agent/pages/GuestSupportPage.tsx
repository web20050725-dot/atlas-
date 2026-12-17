import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Headphones, KeyRound, RefreshCw, Save, ShieldAlert } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { agentApi } from '@/features/agent/api';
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
      toast.success('分享链接 key 已轮换，旧链接立即失效');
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

  return (
    <div className="space-y-5">
      <PageHeader
        title="访客 AI 客服"
        description="对外公开免登录客服：仅检索 public_external 知识库空间，内置频控与敏感词守卫，并统计访客提问。"
        actions={
          <div className="flex items-center gap-2">
            <StatusTag
              label={config.data?.enabled ? '已开启' : '未开启'}
              tone={config.data?.enabled ? 'success' : 'neutral'}
            />
            <Button
              variant="outline"
              disabled={rotate.isPending}
              onClick={() => {
                if (window.confirm('轮换后旧分享链接将立即失效，确认继续？')) rotate.mutate();
              }}
            >
              <KeyRound className="h-4 w-4" /> 轮换分享 key
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-muted/40 px-4 py-3 text-xs leading-6 text-ink-2">
        <ShieldAlert className="h-4 w-4 text-primary" />
        访客只能看到 public_external 分类的公开资料；内部 hr / finance 等分类与文档标题不会出现在索引、引用或回答中。
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.05fr_0.95fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Headphones className="h-4 w-4" /> 客服配置
            </CardTitle>
            <CardDescription>关闭后公开页与提问接口均返回不可用；敏感词命中会被拦截并记入访客日志。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <div className="flex items-center justify-between rounded-control border border-line px-3 py-2">
              <div>
                <p className="font-medium text-ink">启用对外访客客服</p>
                <p className="text-xs text-ink-3">开启后可通过下方免登录链接访问</p>
              </div>
              <label className="flex items-center gap-2 text-xs text-ink-2">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(event) => setEnabled(event.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                {enabled ? '已开启' : '已关闭'}
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs text-ink-2">客服标题</span>
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={60}
                className="h-9 w-full rounded-control border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-primary"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs text-ink-2">欢迎语</span>
              <textarea
                value={welcome}
                onChange={(event) => setWelcome(event.target.value)}
                rows={2}
                maxLength={300}
                className="w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-primary"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs text-ink-2">频控上限（每访客 IP 每分钟提问次数，1–120）</span>
              <input
                type="number"
                min={1}
                max={120}
                value={rateLimitRpm}
                onChange={(event) => setRateLimitRpm(Math.min(120, Math.max(1, Number(event.target.value) || 1)))}
                className="h-9 w-32 rounded-control border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-primary"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs text-ink-2">敏感词（每行一个，或用逗号分隔）</span>
              <textarea
                value={blockedWords}
                onChange={(event) => setBlockedWords(event.target.value)}
                rows={3}
                placeholder={'银行卡号\n内部薪酬'}
                className="w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-primary"
              />
            </label>

            <div className="flex items-center gap-2">
              <Button disabled={save.isPending} onClick={() => save.mutate()}>
                <Save className="h-4 w-4" /> {save.isPending ? '保存中…' : '保存配置'}
              </Button>
              {config.data?.updatedAt && (
                <span className="text-[11px] text-ink-3">最近更新：{formatTime(config.data.updatedAt)}</span>
              )}
            </div>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">公开分享链接</CardTitle>
              <CardDescription>访客免登录打开；轮换 key 后旧链接立即失效。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex items-center gap-2 rounded-control border border-line bg-muted/50 px-3 py-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-2" title={shareUrl}>
                  {shareUrl || '正在生成分享链接…'}
                </span>
                <Button variant="outline" size="sm" disabled={!shareUrl} onClick={() => void copyShareUrl()}>
                  <Copy className="h-3.5 w-3.5" /> 复制
                </Button>
              </div>
              <p className="text-[11px] text-ink-3">
                请先在「系统设置」将公开资料文档上传到知识库分类 <code>public_external</code>。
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
                  <p className="mt-1 text-2xl font-semibold text-ink num">{item.value}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle className="text-base">近 7 天访客提问</CardTitle>
                <CardDescription>被频控或敏感词拦截的请求也计入统计。</CardDescription>
              </div>
              <Button variant="ghost" size="sm" onClick={() => void stats.refetch()}>
                <RefreshCw className="h-3.5 w-3.5" /> 刷新
              </Button>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs">
              {(stats.data?.last7Days ?? []).length === 0 && (
                <p className="text-ink-3">暂无访客提问记录。</p>
              )}
              {(stats.data?.last7Days ?? []).map((item) => (
                <div key={item.date} className="flex items-center justify-between rounded-control border border-line px-3 py-1.5">
                  <span className="text-ink-2">{item.date}</span>
                  <span className="text-ink">
                    {item.count} 次{item.blocked > 0 ? ` · 拦截 ${item.blocked}` : ''}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">近期访客问答</CardTitle>
          <CardDescription>仅展示对外客服日志，便于核查命中情况与拦截原因。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {(stats.data?.recent ?? []).map((log) => (
            <div key={log.id} className="rounded-control border border-line px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-ink">{log.question}</span>
                <div className="flex items-center gap-2">
                  {log.blocked ? (
                    <StatusTag label={`拦截：${log.blockReason ?? '风控'}`} tone="danger" />
                  ) : (
                    <StatusTag label={`命中 ${log.hitCount} 条`} tone="neutral" />
                  )}
                  <span className="text-[10px] text-ink-3">{formatTime(log.createdAt)}</span>
                </div>
              </div>
              {log.answer && <p className="mt-1 leading-5 text-ink-2">{log.answer}</p>}
            </div>
          ))}
          {(stats.data?.recent ?? []).length === 0 && (
            <p className="text-xs text-ink-3">暂无访客问答日志。</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}