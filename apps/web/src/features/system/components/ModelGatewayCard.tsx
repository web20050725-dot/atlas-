import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { PlugZap, Settings2, ShieldCheck, Zap } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  FormDrawer,
  FormField,
  Input,
  Select,
  StatusTag,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { systemApi, type ModelPresetView } from '@/features/system/api';
import { queryKeys } from '@/lib/query';

/**
 * 模型网关与主备容灾摘要卡 + 配置抽屉：
 * 首屏仅展示当前接入摘要，完整配置收口到右侧抽屉，并在变更嵌入模型/维度时二次确认重嵌入风险。
 */
export function ModelGatewayCard() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({
    queryKey: [...queryKeys.system.settings, 'model'],
    queryFn: systemApi.modelSettings,
  });

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmReembed, setConfirmReembed] = useState(false);
  const [preset, setPreset] = useState('custom');
  const [baseUrl, setBaseUrl] = useState('');
  const [chatModel, setChatModel] = useState('');
  const [timeoutMs, setTimeoutMs] = useState('20000');
  const [maxRetries, setMaxRetries] = useState('1');
  const [embeddingModel, setEmbeddingModel] = useState('');
  const [embeddingDim, setEmbeddingDim] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [backupBaseUrl, setBackupBaseUrl] = useState('');
  const [backupChatModel, setBackupChatModel] = useState('');
  const [backupTimeoutMs, setBackupTimeoutMs] = useState('20000');
  const [backupApiKey, setBackupApiKey] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const syncFormFromServer = () => {
    const data = settingsQuery.data;
    if (!data) return;
    setPreset(data.preset ?? 'custom');
    setBaseUrl(data.baseUrl ?? '');
    setChatModel(data.chatModel ?? '');
    setTimeoutMs(String(data.timeoutMs ?? 20000));
    setMaxRetries(String(data.maxRetries ?? 1));
    setEmbeddingModel(data.embeddingModel ?? '');
    setEmbeddingDim(data.embeddingDim ? String(data.embeddingDim) : '');
    setBackupBaseUrl(data.backup?.baseUrl ?? '');
    setBackupChatModel(data.backup?.chatModel ?? '');
    setBackupTimeoutMs(String(data.backup?.timeoutMs ?? data.timeoutMs ?? 20000));
    setApiKey('');
    setBackupApiKey('');
  };

  useEffect(() => {
    syncFormFromServer();
    // 仅在服务端配置加载更新时同步初始值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsQuery.data]);

  const presets: ModelPresetView[] = useMemo(
    () => settingsQuery.data?.presets ?? [],
    [settingsQuery.data?.presets],
  );

  const presetOptions = useMemo(() => {
    if (presets.length === 0) {
      return [{ value: 'custom', label: '自定义 OpenAI 兼容网关' }];
    }
    return presets.map((item) => ({ value: item.id, label: item.name }));
  }, [presets]);

  const currentPresetName = useMemo(() => {
    const id = settingsQuery.data?.preset ?? 'custom';
    return presets.find((item) => item.id === id)?.name ?? '自定义网关';
  }, [presets, settingsQuery.data?.preset]);

  const applyPreset = (presetId: string) => {
    setPreset(presetId);
    const found = presets.find((item) => item.id === presetId);
    if (!found || found.id === 'custom') return;
    setBaseUrl(found.baseUrl);
    setChatModel(found.chatModel);
    setEmbeddingModel(found.embeddingModel ?? '');
    setEmbeddingDim(found.embeddingDim ? String(found.embeddingDim) : '');
    if (found.backupChatModel) {
      setBackupBaseUrl(found.baseUrl);
      setBackupChatModel(found.backupChatModel);
      setBackupTimeoutMs((current) => current || '20000');
    }
  };

  const buildPayload = () => {
    const trimmedBackupBaseUrl = backupBaseUrl.trim();
    const timeout = Number(timeoutMs) || 20000;
    const dim = embeddingDim.trim() ? Number(embeddingDim) : null;
    return {
      preset,
      baseUrl: baseUrl.trim(),
      chatModel: chatModel.trim(),
      timeoutMs: timeout,
      maxRetries: Number.isFinite(Number(maxRetries)) ? Number(maxRetries) : 1,
      embeddingModel: embeddingModel.trim() || null,
      embeddingDim: dim,
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      backupBaseUrl: trimmedBackupBaseUrl || null,
      ...(trimmedBackupBaseUrl
        ? {
            backupChatModel: backupChatModel.trim() || null,
            backupTimeoutMs: Number(backupTimeoutMs) || timeout,
            ...(backupApiKey.trim() ? { backupApiKey: backupApiKey.trim() } : {}),
          }
        : { backupChatModel: null, backupApiKey: null }),
    };
  };

  const willTriggerReembed = () => {
    const prevModel = (settingsQuery.data?.embeddingModel ?? '').trim();
    const nextModel = embeddingModel.trim();
    const prevDim = settingsQuery.data?.embeddingDim ?? null;
    const nextDim = embeddingDim.trim() ? Number(embeddingDim) : null;
    return Boolean(settingsQuery.data && (prevModel !== nextModel || prevDim !== nextDim));
  };

  const save = useMutation({
    mutationFn: () => systemApi.updateModelSettings(buildPayload()),
    onSuccess: (result) => {
      toast.success(
        result.reembedQueued
          ? '模型配置已保存，知识库已排入重新向量化队列'
          : '模型配置已保存',
      );
      setApiKey('');
      setBackupApiKey('');
      setConfirmReembed(false);
      setDrawerOpen(false);
      void queryClient.invalidateQueries({ queryKey: [...queryKeys.system.settings, 'model'] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const test = useMutation({
    mutationFn: (override?: { baseUrl: string; chatModel: string; timeoutMs: number; apiKey?: string }) =>
      systemApi.testModel({
        baseUrl: override ? override.baseUrl : baseUrl.trim(),
        chatModel: override ? override.chatModel : chatModel.trim(),
        timeoutMs: override ? override.timeoutMs : Number(timeoutMs) || 20000,
        ...(override?.apiKey ? { apiKey: override.apiKey } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      }),
    onSuccess: (result) => {
      setTestResult({
        ok: result.ok,
        text: result.ok
          ? `连通正常（${result.latencyMs}ms${result.model ? ` · ${result.model}` : ''}）`
          : `连通失败：${result.message}`,
      });
      if (result.ok) toast.success('主模型连通测试通过');
      else toast.error(result.message);
    },
    onError: (error: Error) => setTestResult({ ok: false, text: `连通失败：${error.message}` }),
  });

  const handleSaveClick = () => {
    if (!baseUrl.trim() || !chatModel.trim()) {
      toast.error('请先填写主模型网关地址与对话模型名称');
      return;
    }
    if (willTriggerReembed()) {
      setConfirmReembed(true);
      return;
    }
    save.mutate();
  };

  const data = settingsQuery.data;

  return (
    <>
      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <PlugZap className="h-4 w-4 text-primary" /> 模型网关与主备容灾
            </CardTitle>
            <CardDescription>
              支持主流 OpenAI 兼容模型预设；主模型返回限流、异常或超时时自动退避并切换备用模型。
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusTag
              label={data?.hasApiKey ? '主密钥已配置' : '主密钥未配置'}
              tone={data?.hasApiKey ? 'success' : 'neutral'}
            />
            {data?.backup && (
              <StatusTag label={`备用：${data.backup.chatModel}`} tone="info" />
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={test.isPending || !data?.baseUrl || !data?.chatModel}
              onClick={() =>
                data &&
                test.mutate({
                  baseUrl: data.baseUrl,
                  chatModel: data.chatModel,
                  timeoutMs: data.timeoutMs ?? 20000,
                })
              }
            >
              <Zap className="h-3.5 w-3.5" />
              {test.isPending ? '测试中…' : '测试连通'}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                syncFormFromServer();
                setDrawerOpen(true);
              }}
            >
              <Settings2 className="h-3.5 w-3.5" /> 编辑配置
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-control bg-muted/60 px-3 py-2.5">
              <p className="text-xs text-ink-3">模型预设</p>
              <p className="mt-1 truncate text-sm font-medium text-ink">{currentPresetName}</p>
            </div>
            <div className="rounded-control bg-muted/60 px-3 py-2.5">
              <p className="text-xs text-ink-3">主对话模型</p>
              <p className="mt-1 truncate font-mono text-sm text-ink">{data?.chatModel || '未配置'}</p>
            </div>
            <div className="rounded-control bg-muted/60 px-3 py-2.5">
              <p className="text-xs text-ink-3">主模型网关</p>
              <p className="mt-1 truncate font-mono text-xs text-ink-2">{data?.baseUrl || '未配置'}</p>
            </div>
            <div className="rounded-control bg-muted/60 px-3 py-2.5">
              <p className="text-xs text-ink-3">嵌入模型与超时</p>
              <p className="mt-1 truncate text-sm text-ink num">
                {data?.embeddingModel ? `${data.embeddingModel} (${data.embeddingDim ?? '自动'})` : '未配置嵌入'}
                {' · '}
                {data?.timeoutMs ?? 20000}ms
              </p>
            </div>
          </div>

          {testResult && (
            <div
              className={
                testResult.ok
                  ? 'rounded-control border border-success/30 bg-success/10 px-3 py-2 text-xs text-success'
                  : 'rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger'
              }
            >
              {testResult.text}
            </div>
          )}
        </CardContent>
      </Card>

      <FormDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        width="lg"
        title="配置模型网关与容灾策略"
        description="修改主备模型网关地址、密钥、重试策略与知识库向量嵌入配置；密钥留空则保持原值不变。"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <Button
              variant="outline"
              disabled={test.isPending || !baseUrl.trim() || !chatModel.trim()}
              onClick={() => test.mutate(undefined)}
            >
              <Zap className="h-4 w-4" /> {test.isPending ? '测试中…' : '测试主模型连通'}
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => setDrawerOpen(false)}>
                取消
              </Button>
              <Button
                disabled={save.isPending || !baseUrl.trim() || !chatModel.trim()}
                onClick={handleSaveClick}
              >
                {save.isPending ? '保存中…' : '保存模型配置'}
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-5">
          <div className="space-y-3">
            <p className="text-sm font-semibold text-ink">主模型配置</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="主流模型预设">
                <Select value={preset} onChange={(event) => applyPreset(event.target.value)}>
                  {presetOptions.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="主模型网关地址" required>
                <Input
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  placeholder="https://api.deepseek.com/v1"
                />
              </FormField>
              <FormField label="主对话模型名称" required>
                <Input
                  value={chatModel}
                  onChange={(event) => setChatModel(event.target.value)}
                  placeholder="deepseek-chat"
                />
              </FormField>
              <FormField
                label="主模型 API Key"
                hint={data?.hasApiKey ? '已配置，留空保持不变' : '首次接入请填写对应厂商密钥'}
              >
                <Input
                  type="password"
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  autoComplete="new-password"
                  placeholder={data?.hasApiKey ? '••••••••' : '请输入 API Key'}
                />
              </FormField>
              <FormField label="超时时间（毫秒）" hint="建议 1000–120000">
                <Input
                  type="number"
                  min={1000}
                  max={120000}
                  value={timeoutMs}
                  onChange={(event) => setTimeoutMs(event.target.value)}
                />
              </FormField>
              <FormField label="单模型重试次数（0–3）">
                <Input
                  type="number"
                  min={0}
                  max={3}
                  value={maxRetries}
                  onChange={(event) => setMaxRetries(event.target.value)}
                />
              </FormField>
              <FormField label="知识库嵌入模型（可选）">
                <Input
                  value={embeddingModel}
                  onChange={(event) => setEmbeddingModel(event.target.value)}
                  placeholder="text-embedding-v3"
                />
              </FormField>
              <FormField label="嵌入向量维度（可选）" hint="修改后会触发知识库全量重嵌入">
                <Input
                  type="number"
                  min={1}
                  max={4000}
                  value={embeddingDim}
                  onChange={(event) => setEmbeddingDim(event.target.value)}
                  placeholder="1024"
                />
              </FormField>
            </div>
          </div>

          <div className="space-y-3 rounded-card border border-line bg-muted/40 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" />
              <span className="text-sm font-semibold text-ink">备用容灾模型</span>
              <span className="text-xs text-ink-3">留空备用地址即关闭自动切换</span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="备用网关地址">
                <Input
                  value={backupBaseUrl}
                  onChange={(event) => setBackupBaseUrl(event.target.value)}
                  placeholder="https://api.openai.com/v1"
                />
              </FormField>
              <FormField label="备用对话模型">
                <Input
                  value={backupChatModel}
                  onChange={(event) => setBackupChatModel(event.target.value)}
                  placeholder="gpt-4o-mini"
                />
              </FormField>
              <FormField
                label="备用 API Key"
                hint={data?.backup?.hasApiKey ? '已配置，留空保持不变' : '留空将复用主模型密钥'}
              >
                <Input
                  type="password"
                  value={backupApiKey}
                  onChange={(event) => setBackupApiKey(event.target.value)}
                  autoComplete="new-password"
                  placeholder={data?.backup?.hasApiKey ? '••••••••' : '留空复用主密钥'}
                />
              </FormField>
              <FormField label="备用超时时间（毫秒）">
                <Input
                  type="number"
                  min={1000}
                  max={120000}
                  value={backupTimeoutMs}
                  onChange={(event) => setBackupTimeoutMs(event.target.value)}
                />
              </FormField>
            </div>
          </div>

          {testResult && (
            <div
              className={
                testResult.ok
                  ? 'rounded-control border border-success/30 bg-success/10 px-3 py-2 text-xs text-success'
                  : 'rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger'
              }
            >
              {testResult.text}
            </div>
          )}
        </div>
      </FormDrawer>

      <ConfirmDialog
        open={confirmReembed}
        title="确认修改向量嵌入配置？"
        description="您修改了嵌入模型或向量维度，保存后系统将自动把知识库所有文档排入重新向量化队列，期间检索结果可能短暂波动。"
        summary={{
          label: '新嵌入配置',
          value: `${embeddingModel.trim() || '未启用'} · 维度 ${embeddingDim.trim() || '默认'}`,
        }}
        confirmLabel="确认保存并重嵌入"
        tone="primary"
        loading={save.isPending}
        onClose={() => setConfirmReembed(false)}
        onConfirm={() => save.mutate()}
      />
    </>
  );
}
