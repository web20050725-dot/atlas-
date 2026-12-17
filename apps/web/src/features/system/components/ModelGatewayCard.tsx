import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { PlugZap, Save, ShieldCheck } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { systemApi, type ModelPresetView } from '@/features/system/api';
import { queryKeys } from '@/lib/query';

const INPUT_CLASS =
  'h-9 w-full rounded-control border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-primary';

export function ModelGatewayCard() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({
    queryKey: [...queryKeys.system.settings, 'model'],
    queryFn: systemApi.modelSettings,
  });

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
  const [testResult, setTestResult] = useState<string | null>(null);

  useEffect(() => {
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
  }, [settingsQuery.data]);

  const presets: ModelPresetView[] = settingsQuery.data?.presets ?? [];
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

  const save = useMutation({
    mutationFn: () => systemApi.updateModelSettings(buildPayload()),
    onSuccess: (result) => {
      toast.success(
        result.reembedQueued
          ? '模型配置已保存，知识库已排入重嵌入队列'
          : '模型配置已保存',
      );
      setApiKey('');
      setBackupApiKey('');
      void queryClient.invalidateQueries({ queryKey: [...queryKeys.system.settings, 'model'] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const test = useMutation({
    mutationFn: () =>
      systemApi.testModel({
        baseUrl: baseUrl.trim(),
        chatModel: chatModel.trim(),
        timeoutMs: Number(timeoutMs) || 20000,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      }),
    onSuccess: (result) => {
      setTestResult(
        result.ok
          ? `连通正常（${result.latencyMs}ms${result.model ? ` · ${result.model}` : ''}）`
          : `连通失败：${result.message}`,
      );
      if (result.ok) toast.success('模型连通测试通过');
      else toast.error(result.message);
    },
    onError: (error: Error) => setTestResult(`连通失败：${error.message}`),
  });

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2">
            <PlugZap className="h-4 w-4" /> 模型网关与主备容灾
          </CardTitle>
          <CardDescription>
            支持主流 OpenAI 兼容模型预设；主模型返回 429/5xx 或超时时自动指数退避并切换备用模型。
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <StatusTag
            label={settingsQuery.data?.hasApiKey ? '主密钥已配置' : '主密钥未配置'}
            tone={settingsQuery.data?.hasApiKey ? 'success' : 'neutral'}
          />
          {settingsQuery.data?.backup && (
            <StatusTag
              label={`备用：${settingsQuery.data.backup.chatModel}`}
              tone="info"
            />
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-xs text-ink-2">主流模型预设</span>
            <select
              value={preset}
              onChange={(event) => applyPreset(event.target.value)}
              className={INPUT_CLASS}
            >
              {presets.length === 0 && <option value="custom">自定义 OpenAI 兼容网关</option>}
              {presets.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-ink-2">主模型网关 baseUrl</span>
            <input
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="https://api.deepseek.com/v1"
              className={INPUT_CLASS}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-ink-2">主对话模型 chatModel</span>
            <input
              value={chatModel}
              onChange={(event) => setChatModel(event.target.value)}
              placeholder="deepseek-chat"
              className={INPUT_CLASS}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-ink-2">
              主模型 API Key {settingsQuery.data?.hasApiKey ? '（已配置，留空保持不变）' : ''}
            </span>
            <input
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              autoComplete="new-password"
              placeholder={settingsQuery.data?.hasApiKey ? '••••••••' : '请输入 API Key'}
              className={INPUT_CLASS}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-ink-2">超时时间（毫秒，1000–120000）</span>
            <input
              type="number"
              min={1000}
              max={120000}
              value={timeoutMs}
              onChange={(event) => setTimeoutMs(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-ink-2">每个候选模型重试次数（0–3）</span>
            <input
              type="number"
              min={0}
              max={3}
              value={maxRetries}
              onChange={(event) => setMaxRetries(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-ink-2">嵌入模型（可选）</span>
            <input
              value={embeddingModel}
              onChange={(event) => setEmbeddingModel(event.target.value)}
              placeholder="text-embedding-v3"
              className={INPUT_CLASS}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-ink-2">嵌入维度（可选，修改后触发重嵌入）</span>
            <input
              type="number"
              min={1}
              max={4000}
              value={embeddingDim}
              onChange={(event) => setEmbeddingDim(event.target.value)}
              placeholder="1024"
              className={INPUT_CLASS}
            />
          </label>
        </div>

        <div className="rounded-control border border-line bg-muted/30 p-3">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-ink">
            <ShieldCheck className="h-3.5 w-3.5 text-primary" /> 备用 Provider（Failover）
            <span className="font-normal text-ink-3">留空 baseUrl 表示关闭备用模型</span>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs text-ink-2">备用 baseUrl</span>
              <input
                value={backupBaseUrl}
                onChange={(event) => setBackupBaseUrl(event.target.value)}
                placeholder="https://api.openai.com/v1"
                className={INPUT_CLASS}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-ink-2">备用 chatModel</span>
              <input
                value={backupChatModel}
                onChange={(event) => setBackupChatModel(event.target.value)}
                placeholder="gpt-4o-mini"
                className={INPUT_CLASS}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-ink-2">
                备用 API Key {settingsQuery.data?.backup?.hasApiKey ? '（已配置，留空保持不变）' : '（可选，留空复用主密钥）'}
              </span>
              <input
                type="password"
                value={backupApiKey}
                onChange={(event) => setBackupApiKey(event.target.value)}
                autoComplete="new-password"
                placeholder={settingsQuery.data?.backup?.hasApiKey ? '••••••••' : '留空复用主密钥'}
                className={INPUT_CLASS}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-ink-2">备用超时时间（毫秒）</span>
              <input
                type="number"
                min={1000}
                max={120000}
                value={backupTimeoutMs}
                onChange={(event) => setBackupTimeoutMs(event.target.value)}
                className={INPUT_CLASS}
              />
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={save.isPending || !baseUrl.trim() || !chatModel.trim()} onClick={() => save.mutate()}>
            <Save className="h-4 w-4" /> {save.isPending ? '保存中…' : '保存模型配置'}
          </Button>
          <Button
            variant="outline"
            disabled={test.isPending || !baseUrl.trim() || !chatModel.trim()}
            onClick={() => test.mutate()}
          >
            {test.isPending ? '测试中…' : '测试主模型连通'}
          </Button>
          {testResult && (
            <span className={testResult.startsWith('连通正常') ? 'text-xs text-success' : 'text-xs text-danger'}>
              {testResult}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}