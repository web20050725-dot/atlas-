import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Settings2, Sparkles } from 'lucide-react';
import {
  Button,
  FormDrawer,
  FormField,
  Input,
  Select,
  StatusTag,
  Switch,
  Textarea,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { agentApi, type FloatingBallConfig } from '@/features/agent/api';
import { queryKeys } from '@/lib/query';

const MODE_LABELS: Record<FloatingBallConfig['mode'], string> = {
  auto: '自动按页面判断',
  qa: '制度知识问答',
  action: '对话办事',
  config: '配置助手',
};

const MODE_OPTIONS = [
  { value: 'auto', label: '自动按页面判断' },
  { value: 'qa', label: '制度知识问答' },
  { value: 'action', label: '对话办事' },
  { value: 'config', label: '配置助手' },
];

/**
 * 电脑端全局 AI 悬浮球摘要卡 + 配置抽屉：
 * 去除首屏常驻编辑表单，点击「编辑配置」在右侧抽屉内统一修改。
 */
export function FloatingBallConfigCard() {
  const queryClient = useQueryClient();
  const configQuery = useQuery({
    queryKey: queryKeys.agent.floatingBall,
    queryFn: agentApi.floatingBall,
  });

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [label, setLabel] = useState('AI 助手');
  const [mode, setMode] = useState<FloatingBallConfig['mode']>('auto');
  const [hiddenPathsText, setHiddenPathsText] = useState('');

  const syncFromServer = () => {
    const data = configQuery.data;
    if (!data) return;
    setEnabled(data.enabled);
    setLabel(data.label);
    setMode(data.mode);
    setHiddenPathsText(data.hiddenPaths.join('\n'));
  };

  useEffect(() => {
    syncFromServer();
    // 仅在服务端配置加载更新时回填初始值
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      setDrawerOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.agent.floatingBall });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const data = configQuery.data;

  return (
    <>
      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" /> 电脑端全局 AI 悬浮球
            </CardTitle>
            <CardDescription>
              开启后已登录页面右下角显示快捷入口，自动感知当前页面上下文，支持按路由前缀隐藏。
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <StatusTag
              label={data?.enabled ? '已开启' : '已关闭'}
              tone={data?.enabled ? 'success' : 'neutral'}
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                syncFromServer();
                setDrawerOpen(true);
              }}
            >
              <Settings2 className="h-3.5 w-3.5" /> 编辑配置
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-control bg-muted/60 px-3 py-2.5">
              <p className="text-xs text-ink-3">悬浮球文案</p>
              <p className="mt-1 text-sm font-medium text-ink">{data?.label ?? 'AI 助手'}</p>
            </div>
            <div className="rounded-control bg-muted/60 px-3 py-2.5">
              <p className="text-xs text-ink-3">默认会话模式</p>
              <p className="mt-1 text-sm font-medium text-ink">
                {data?.mode ? MODE_LABELS[data.mode] : '自动按页面判断'}
              </p>
            </div>
            <div className="rounded-control bg-muted/60 px-3 py-2.5">
              <p className="text-xs text-ink-3">隐藏页面规则</p>
              <p className="mt-1 text-sm text-ink num">
                {data?.hiddenPaths.length ? `${data.hiddenPaths.length} 条路径前缀` : '全站展示'}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <FormDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="配置电脑端全局 AI 悬浮球"
        description="保存后对全部已登录员工实时生效，退出登录会自动清理会话态与缓存。"
        footer={
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => setDrawerOpen(false)}>
              取消
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? '保存中…' : '保存悬浮球配置'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between rounded-control border border-line bg-muted/40 px-3.5 py-3">
            <div>
              <p className="text-sm font-medium text-ink">启用全局悬浮球</p>
              <p className="mt-0.5 text-xs text-ink-3">
                关闭后员工仍可通过顶部助手按钮随时唤起 AI 对话
              </p>
            </div>
            <Switch
              checked={enabled}
              onChange={setEnabled}
              label={enabled ? '已开启' : '已关闭'}
            />
          </div>

          <FormField label="悬浮球文案" hint="1–20 字，展示在悬浮入口胶囊上">
            <Input
              value={label}
              maxLength={20}
              placeholder="AI 助手"
              onChange={(event) => setLabel(event.target.value)}
            />
          </FormField>

          <FormField label="打开后的默认会话模式">
            <Select
              value={mode}
              onChange={(event) => setMode(event.target.value as FloatingBallConfig['mode'])}
            >
              {MODE_OPTIONS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </FormField>

          <FormField
            label="隐藏路径前缀（可选）"
            hint="每行填写一个以 / 开头的路径前缀，匹配页面将自动隐藏悬浮球"
          >
            <Textarea
              rows={4}
              value={hiddenPathsText}
              onChange={(event) => setHiddenPathsText(event.target.value)}
              placeholder={'/system/changesets\n/agent/runs'}
            />
          </FormField>
        </div>
      </FormDrawer>
    </>
  );
}
