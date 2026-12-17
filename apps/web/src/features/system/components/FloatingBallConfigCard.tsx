import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Save, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { agentApi, type FloatingBallConfig } from '@/features/agent/api';
import { queryKeys } from '@/lib/query';

const INPUT_CLASS =
  'h-9 w-full rounded-control border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-primary';

export function FloatingBallConfigCard() {
  const queryClient = useQueryClient();
  const configQuery = useQuery({
    queryKey: queryKeys.agent.floatingBall,
    queryFn: agentApi.floatingBall,
  });

  const [enabled, setEnabled] = useState(false);
  const [label, setLabel] = useState('AI 助手');
  const [mode, setMode] = useState<FloatingBallConfig['mode']>('auto');
  const [hiddenPathsText, setHiddenPathsText] = useState('');

  useEffect(() => {
    const data = configQuery.data;
    if (!data) return;
    setEnabled(data.enabled);
    setLabel(data.label);
    setMode(data.mode);
    setHiddenPathsText(data.hiddenPaths.join('\n'));
  }, [configQuery.data]);

  const save = useMutation({
    mutationFn: () =>
      agentApi.updateFloatingBall({
        enabled,
        label: label.trim() || 'AI 助手',
        mode,
        hiddenPaths: hiddenPathsText
          .split('\n')
          .map((item) => item.trim())
          .filter((item) => item.startsWith('/')),
      }),
    onSuccess: (data) => {
      toast.success(data.enabled ? '悬浮球配置已保存并开启' : '悬浮球配置已保存（当前关闭）');
      void queryClient.invalidateQueries({ queryKey: queryKeys.agent.floatingBall });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Sparkles className="h-4 w-4" /> 电脑端全局 AI 悬浮球
        </CardTitle>
        <CardDescription>
          开启后所有已登录页面右下角显示悬浮入口；路由切换自动注入页面上下文，隐藏路径下按页隐藏，退出登录立即清理会话态与缓存。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex items-center justify-between rounded-control border border-line px-3 py-2">
          <div>
            <p className="font-medium text-ink">启用全局悬浮球</p>
            <p className="text-xs text-ink-3">配置保存在系统设置 agent.floating_ball，登录用户实时生效</p>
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

        <div className="grid gap-3 md:grid-cols-3">
          <label className="block space-y-1">
            <span className="text-xs text-ink-2">悬浮球文案（1–20 字）</span>
            <input
              value={label}
              maxLength={20}
              onChange={(event) => setLabel(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-ink-2">打开后的会话模式</span>
            <select
              value={mode}
              onChange={(event) => setMode(event.target.value as FloatingBallConfig['mode'])}
              className={INPUT_CLASS}
            >
              <option value="auto">自动按页面判断</option>
              <option value="qa">知识问答</option>
              <option value="action">对话办事</option>
              <option value="config">配置助手</option>
            </select>
          </label>
          <label className="block space-y-1 md:col-span-1">
            <span className="text-xs text-ink-2">隐藏路径（每行一个，按路径前缀匹配）</span>
            <textarea
              value={hiddenPathsText}
              onChange={(event) => setHiddenPathsText(event.target.value)}
              rows={2}
              placeholder={'/system/changesets\n/agent/runs'}
              className="w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-primary"
            />
          </label>
        </div>

        <Button disabled={save.isPending} onClick={() => save.mutate()}>
          <Save className="h-4 w-4" /> {save.isPending ? '保存中…' : '保存悬浮球配置'}
        </Button>
      </CardContent>
    </Card>
  );
}