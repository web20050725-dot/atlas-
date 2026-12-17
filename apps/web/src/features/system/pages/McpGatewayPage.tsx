import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, KeyRound, Plug, RefreshCw, ShieldAlert, Wrench } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { getStatusMeta } from '@/config/status';
import { mcpApi, type McpApiKey, type McpExternalServer } from '@/features/system/api';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';
import { STATUS, type Status } from '@/types/domain';

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN');
}

function keyStatusCode(key: McpApiKey): Status {
  if (key.status === 'revoked') return STATUS.REVOKED;
  if (key.expiresAt && new Date(key.expiresAt).getTime() <= Date.now()) {
    return STATUS.EXPIRED;
  }
  return key.status === 'active' ? STATUS.ACTIVE : STATUS.INACTIVE;
}

export default function McpGatewayPage() {
  const queryClient = useQueryClient();
  const canWriteKey = useSessionStore((state) => state.hasPermission('mcp:key:write'));
  const canReadServer = useSessionStore((state) => state.hasPermission('mcp:server:read'));
  const canWriteServer = useSessionStore((state) => state.hasPermission('mcp:server:write'));

  const [keyName, setKeyName] = useState('');
  const [allowedToolsText, setAllowedToolsText] = useState('');
  const [rateLimitRpm, setRateLimitRpm] = useState('120');
  const [issuedToken, setIssuedToken] = useState<string | null>(null);

  const status = useQuery({ queryKey: queryKeys.system.mcpStatus, queryFn: mcpApi.status });
  const keys = useQuery({ queryKey: queryKeys.system.mcpKeys, queryFn: mcpApi.keys });
  const servers = useQuery({
    queryKey: queryKeys.config.mcpServers,
    queryFn: mcpApi.servers,
    enabled: canReadServer,
  });

  const createKey = useMutation({
    mutationFn: () => {
      const allowedTools = allowedToolsText
        .split(/[,，\s]+/)
        .map((item) => item.trim())
        .filter(Boolean);
      const rpm = Number(rateLimitRpm);
      return mcpApi.createKey({
        name: keyName.trim(),
        ...(allowedTools.length > 0 ? { allowedTools } : {}),
        ...(Number.isFinite(rpm) && rpm > 0 ? { rateLimitRpm: Math.round(rpm) } : {}),
      });
    },
    onSuccess: (result) => {
      setIssuedToken(result.token);
      setKeyName('');
      setAllowedToolsText('');
      toast.success('MCP 密钥已签发，令牌仅展示这一次');
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.mcpKeys });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const revokeKey = useMutation({
    mutationFn: (id: string) => mcpApi.revokeKey(id),
    onSuccess: () => {
      toast.success('密钥已吊销');
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.mcpKeys });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const discover = useMutation({
    mutationFn: (code: string) => mcpApi.discoverServer(code),
    onSuccess: (result) => {
      toast.success(`已发现 ${result.tools.length} 个外部工具`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.config.mcpServers });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  async function copy(value: string, tip: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(tip);
    } catch {
      toast.error('复制失败，请手动选择文本复制');
    }
  }

  const toolList = status.data?.tools ?? [];
  const keyList = keys.data?.items ?? [];
  const serverList: McpExternalServer[] = servers.data?.items ?? [];
  const endpoint = status.data?.endpoint ?? '/api/v1/mcp/stream';

  return (
    <div className="space-y-5">
      <PageHeader
        title="MCP 网关"
        description="Atlas 既是受控的 MCP Server，也能按需加载外部 MCP 工具；所有调用都按绑定真实用户的权限与数据范围执行。"
      />

      <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-muted/40 px-4 py-3 text-xs leading-6 text-ink-2">
        <ShieldAlert className="h-4 w-4 text-primary" />
        密钥只保存哈希、令牌仅在签发时展示一次；MCP
        不提供配置发布类工具，写入类工具需走草稿确认或幂等键。
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Plug className="h-4 w-4" /> 服务端接入
            </CardTitle>
            <CardDescription>
              无状态 Streamable HTTP，支持 Authorization: Bearer 或 X-Mcp-Key。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2">
              <div className="min-w-0">
                <p className="text-[11px] text-ink-3">Streamable HTTP 端点（POST）</p>
                <p className="truncate font-mono text-sm text-ink">{endpoint}</p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void copy(endpoint, '已复制端点路径')}
              >
                <Copy className="h-3.5 w-3.5" /> 复制
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-control bg-muted/50 px-3 py-2">
                <p className="text-[11px] text-ink-3">协议版本</p>
                <p className="mt-0.5 text-ink">
                  {(status.data?.protocolVersions ?? []).join(' / ') || '—'}
                </p>
              </div>
              <div className="rounded-control bg-muted/50 px-3 py-2">
                <p className="text-[11px] text-ink-3">默认版本</p>
                <p className="mt-0.5 text-ink">{status.data?.defaultProtocolVersion ?? '—'}</p>
              </div>
              <div className="rounded-control bg-muted/50 px-3 py-2">
                <p className="text-[11px] text-ink-3">服务标识</p>
                <p className="mt-0.5 text-ink">
                  {status.data?.serverInfo.name ?? '—'} {status.data?.serverInfo.version ?? ''}
                </p>
              </div>
              <div className="rounded-control bg-muted/50 px-3 py-2">
                <p className="text-[11px] text-ink-3">会话模式</p>
                <p className="mt-0.5 text-ink">
                  {status.data?.stateless ? '无状态（不签发 Session）' : '有状态'}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Wrench className="h-4 w-4" /> 工具目录（{toolList.length}）
            </CardTitle>
            <CardDescription>
              只读工具直接查询；写入工具先落草稿或要求幂等键，不暴露配置发布能力。
            </CardDescription>
          </CardHeader>
          <CardContent className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {toolList.map((tool) => (
              <div key={tool.name} className="rounded-control border border-line px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-ink">{tool.name}</span>
                  <StatusTag
                    label={tool.write ? '写入' : '只读'}
                    tone={tool.write ? 'warning' : 'success'}
                  />
                </div>
                <p className="mt-1 text-xs leading-5 text-ink-2">{tool.description}</p>
              </div>
            ))}
            {toolList.length === 0 && <p className="text-xs text-ink-3">暂无工具目录数据。</p>}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4" /> API 密钥（{keyList.length}）
            </CardTitle>
            <CardDescription>
              密钥绑定真实用户，调用时继承其功能权限、数据范围与字段裁剪；禁止绑定服务账号。
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {canWriteKey && (
            <div className="grid gap-2 rounded-control border border-line bg-muted/30 p-3 md:grid-cols-[1fr_1fr_140px_auto] md:items-end">
              <label className="space-y-1 text-xs text-ink-2">
                <span>密钥名称</span>
                <Input
                  value={keyName}
                  maxLength={80}
                  placeholder="例如：Claude Desktop 个人密钥"
                  onChange={(event) => setKeyName(event.target.value)}
                />
              </label>
              <label className="space-y-1 text-xs text-ink-2">
                <span>允许工具（可选，逗号分隔；留空表示全部）</span>
                <Input
                  value={allowedToolsText}
                  placeholder="who_am_i, record_list"
                  onChange={(event) => setAllowedToolsText(event.target.value)}
                />
              </label>
              <label className="space-y-1 text-xs text-ink-2">
                <span>每分钟限流</span>
                <Input
                  type="number"
                  min={1}
                  max={6000}
                  value={rateLimitRpm}
                  onChange={(event) => setRateLimitRpm(event.target.value)}
                />
              </label>
              <Button
                disabled={!keyName.trim() || createKey.isPending}
                onClick={() => createKey.mutate()}
              >
                {createKey.isPending ? '签发中…' : '签发密钥'}
              </Button>
            </div>
          )}

          {issuedToken && (
            <div className="space-y-2 rounded-control border border-warning/40 bg-warning/10 p-3">
              <p className="text-xs font-medium text-ink">
                新令牌仅展示这一次，请立即复制保存；关闭或刷新后将无法再次查看。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded bg-surface px-2 py-1.5 font-mono text-xs text-ink">
                  {issuedToken}
                </code>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void copy(issuedToken, '已复制 MCP 令牌')}
                >
                  <Copy className="h-3.5 w-3.5" /> 复制
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setIssuedToken(null)}>
                  我已保存
                </Button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="text-ink-3">
                <tr className="border-b border-line">
                  <th className="py-2 pr-3 font-medium">名称 / Key ID</th>
                  <th className="py-2 pr-3 font-medium">绑定用户</th>
                  <th className="py-2 pr-3 font-medium">工具范围</th>
                  <th className="py-2 pr-3 font-medium">限流</th>
                  <th className="py-2 pr-3 font-medium">状态</th>
                  <th className="py-2 pr-3 font-medium">最近使用</th>
                  <th className="py-2 font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {keyList.map((key) => {
                  const badge = getStatusMeta(keyStatusCode(key));
                  return (
                    <tr key={key.id} className="border-b border-line/60 last:border-0">
                      <td className="py-2.5 pr-3">
                        <p className="text-sm text-ink">{key.name}</p>
                        <p className="font-mono text-[11px] text-ink-3">{key.keyId}</p>
                      </td>
                      <td className="py-2.5 pr-3 text-ink-2">
                        <p className="text-xs text-ink">
                          {key.userName || key.username || key.userId}
                        </p>
                        {key.username && (
                          <p className="font-mono text-[11px] text-ink-3">{key.username}</p>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-ink-2">
                        {key.allowedTools.length > 0 ? (
                          <span className="break-all">{key.allowedTools.join(', ')}</span>
                        ) : (
                          '全部只读/写入工具'
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-ink-2">{key.rateLimitRpm} 次/分</td>
                      <td className="py-2.5 pr-3">
                        <StatusTag label={badge.label} tone={badge.tone} />
                      </td>
                      <td className="py-2.5 pr-3 text-ink-2">{formatTime(key.lastUsedAt)}</td>
                      <td className="py-2.5">
                        {canWriteKey && key.status === 'active' ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={revokeKey.isPending}
                            onClick={() => revokeKey.mutate(key.id)}
                          >
                            吊销
                          </Button>
                        ) : (
                          <span className="text-ink-3">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {keyList.length === 0 && (
              <p className="py-6 text-center text-xs text-ink-3">
                还没有 MCP 密钥，签发后即可接入外部客户端。
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Plug className="h-4 w-4" /> 外部 MCP 服务（{serverList.length}）
          </CardTitle>
          <CardDescription>
            外部服务只能通过配置变更集 mcp.server.upsert / mcp.server.remove
            注册（高风险、需显式确认），出站调用统一经过 SSRF 守卫。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!canReadServer ? (
            <p className="text-xs text-ink-3">
              当前账号没有查看外部 MCP 服务的权限（mcp:server:read）。
            </p>
          ) : (
            <div className="space-y-2">
              {serverList.map((server) => (
                <div
                  key={server.code}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-line px-3 py-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink">{server.name}</span>
                      <code className="font-mono text-[11px] text-ink-3">{server.code}</code>
                      <StatusTag
                        label={
                          getStatusMeta(server.enabled ? STATUS.ACTIVE : STATUS.INACTIVE).label
                        }
                        tone={getStatusMeta(server.enabled ? STATUS.ACTIVE : STATUS.INACTIVE).tone}
                      />
                      <StatusTag label={`${server.toolCount} 个工具`} tone="info" />
                    </div>
                    <p className="truncate font-mono text-[11px] text-ink-3">{server.url}</p>
                    <p className="text-[11px] text-ink-3">
                      认证：{server.authType}
                      {server.hasAuthToken ? '（已配置令牌）' : ''} · 最近发现：
                      {formatTime(server.lastDiscoveredAt)}
                    </p>
                  </div>
                  {canWriteServer && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!server.enabled || discover.isPending}
                      onClick={() => discover.mutate(server.code)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {discover.isPending ? '发现中…' : '发现工具'}
                    </Button>
                  )}
                </div>
              ))}
              {serverList.length === 0 && (
                <p className="py-4 text-xs text-ink-3">
                  暂无已注册的外部 MCP 服务；请在「配置版本」中创建包含 mcp.server.upsert
                  的变更集并确认高风险后应用。
                </p>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
