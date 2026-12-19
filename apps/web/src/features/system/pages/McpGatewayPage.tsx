import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, KeyRound, Plug, Plus, RefreshCw, ShieldAlert, Wrench } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  DataTable,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  StatusTag,
  type DataTableColumn,
} from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getStatusMeta } from '@/config/status';
import { mcpApi, type McpApiKey, type McpExternalServer } from '@/features/system/api';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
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

const AUTH_TYPE_LABELS: Record<string, string> = {
  bearer: 'Bearer 令牌认证',
  header: '自定义请求头认证',
  none: '无认证',
};

export default function McpGatewayPage() {
  const queryClient = useQueryClient();
  const canWriteKey = useSessionStore((state) => state.hasPermission('mcp:key:write'));
  const canReadServer = useSessionStore((state) => state.hasPermission('mcp:server:read'));
  const canWriteServer = useSessionStore((state) => state.hasPermission('mcp:server:write'));

  const [issueDrawerOpen, setIssueDrawerOpen] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [rateLimitRpm, setRateLimitRpm] = useState('120');
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<McpApiKey | null>(null);

  const status = useQuery({ queryKey: queryKeys.system.mcpStatus, queryFn: mcpApi.status });
  const keys = useQuery({ queryKey: queryKeys.system.mcpKeys, queryFn: mcpApi.keys });
  const servers = useQuery({
    queryKey: queryKeys.config.mcpServers,
    queryFn: mcpApi.servers,
    enabled: canReadServer,
  });

  const createKey = useMutation({
    mutationFn: () => {
      const rpm = Number(rateLimitRpm);
      return mcpApi.createKey({
        name: keyName.trim(),
        ...(selectedTools.length > 0 ? { allowedTools: selectedTools } : {}),
        ...(Number.isFinite(rpm) && rpm > 0 ? { rateLimitRpm: Math.round(rpm) } : {}),
      });
    },
    onSuccess: (result) => {
      setIssuedToken(result.token);
      setKeyName('');
      setSelectedTools([]);
      setRateLimitRpm('120');
      setIssueDrawerOpen(false);
      toast.success('MCP 密钥已签发，令牌仅展示这一次');
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.mcpKeys });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const revokeKey = useMutation({
    mutationFn: (id: string) => mcpApi.revokeKey(id),
    onSuccess: () => {
      toast.success('MCP 密钥已吊销');
      setRevokeTarget(null);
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

  const toggleTool = (toolName: string) => {
    setSelectedTools((prev) =>
      prev.includes(toolName) ? prev.filter((item) => item !== toolName) : [...prev, toolName],
    );
  };

  const toolList = useMemo(() => status.data?.tools ?? [], [status.data?.tools]);
  const keyList = useMemo(() => keys.data?.items ?? [], [keys.data?.items]);
  const serverList: McpExternalServer[] = useMemo(
    () => servers.data?.items ?? [],
    [servers.data?.items],
  );
  const endpoint = status.data?.endpoint ?? '/api/v1/mcp/stream';

  const keyColumns: DataTableColumn<McpApiKey>[] = useMemo(
    () => [
      {
        id: 'name',
        header: '密钥名称 / ID',
        cell: ({ row }) => (
          <div className="min-w-[180px]">
            <p className="font-medium text-ink">{row.original.name}</p>
            <p className="font-mono text-xs text-ink-3">{row.original.keyId}</p>
          </div>
        ),
      },
      {
        id: 'user',
        header: '绑定员工',
        cell: ({ row }) => (
          <div>
            <p className="text-ink">
              {row.original.userName || row.original.username || row.original.userId}
            </p>
            {row.original.username && (
              <p className="font-mono text-xs text-ink-3">{row.original.username}</p>
            )}
          </div>
        ),
      },
      {
        id: 'tools',
        header: '允许工具范围',
        cell: ({ row }) =>
          row.original.allowedTools.length > 0 ? (
            <span className="break-all font-mono text-xs text-ink-2">
              {row.original.allowedTools.join('、')}
            </span>
          ) : (
            <span className="text-ink-2">全部受控工具</span>
          ),
      },
      {
        id: 'rateLimit',
        header: '限流',
        cell: ({ row }) => <span className="num text-ink-2">{row.original.rateLimitRpm} 次/分</span>,
      },
      {
        id: 'status',
        header: '状态',
        cell: ({ row }) => {
          const badge = getStatusMeta(keyStatusCode(row.original));
          return <StatusTag label={badge.label} tone={badge.tone} />;
        },
      },
      {
        id: 'lastUsedAt',
        header: '最近使用',
        cell: ({ row }) => <span className="num text-ink-2">{formatTime(row.original.lastUsedAt)}</span>,
      },
      {
        id: 'actions',
        header: '操作',
        cell: ({ row }) =>
          canWriteKey && row.original.status === 'active' ? (
            <Button
              variant="ghost"
              size="sm"
              className="text-danger hover:text-danger"
              disabled={revokeKey.isPending}
              onClick={() => setRevokeTarget(row.original)}
            >
              吊销
            </Button>
          ) : (
            <span className="text-ink-3">—</span>
          ),
      },
    ],
    [canWriteKey, revokeKey.isPending],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="MCP 网关"
        description="Atlas 既可作为受控 MCP Server 供外部客户端调用，也可按需接入外部 MCP 工具；所有调用严格继承真实员工权限与数据范围。"
        actions={
          canWriteKey ? (
            <Button onClick={() => setIssueDrawerOpen(true)}>
              <Plus className="h-4 w-4" /> 签发 API 密钥
            </Button>
          ) : undefined
        }
      />

      <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-muted/40 px-4 py-3 text-xs leading-6 text-ink-2">
        <ShieldAlert className="h-4 w-4 text-primary" />
        安全机制：密钥仅保存单向哈希，明文令牌只在签发时展示一次；MCP 网关绝不开放配置发布权限，写入类调用一律走草稿确认或幂等键。
      </div>

      {issuedToken && (
        <div className="space-y-2 rounded-card border border-warning/40 bg-warning/10 p-4">
          <p className="text-sm font-medium text-ink">
            新签发令牌仅展示这一次，请立即复制保存；关闭提示或刷新页面后无法再次查看。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-control border border-line bg-surface px-3 py-2 font-mono text-xs text-ink">
              {issuedToken}
            </code>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void copy(issuedToken, '已复制 MCP 令牌')}
            >
              <Copy className="h-3.5 w-3.5" /> 复制令牌
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setIssuedToken(null)}>
              我已保存
            </Button>
          </div>
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Plug className="h-4 w-4 text-primary" /> 服务端接入信息
            </CardTitle>
            <CardDescription>
              无状态 Streamable HTTP 协议，支持 Authorization: Bearer 或 X-Mcp-Key 鉴权。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between gap-2 rounded-control border border-line px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-xs text-ink-3">Streamable HTTP 端点（POST）</p>
                <p className="mt-0.5 truncate font-mono text-sm text-ink">{endpoint}</p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void copy(endpoint, '已复制端点路径')}
              >
                <Copy className="h-3.5 w-3.5" /> 复制
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-control bg-muted/60 px-3 py-2.5">
                <p className="text-xs text-ink-3">支持协议版本</p>
                <p className="mt-1 text-ink num">
                  {(status.data?.protocolVersions ?? []).join(' / ') || '—'}
                </p>
              </div>
              <div className="rounded-control bg-muted/60 px-3 py-2.5">
                <p className="text-xs text-ink-3">默认协议版本</p>
                <p className="mt-1 text-ink num">{status.data?.defaultProtocolVersion ?? '—'}</p>
              </div>
              <div className="rounded-control bg-muted/60 px-3 py-2.5">
                <p className="text-xs text-ink-3">服务标识</p>
                <p className="mt-1 text-ink">
                  {status.data?.serverInfo.name ?? '—'} {status.data?.serverInfo.version ?? ''}
                </p>
              </div>
              <div className="rounded-control bg-muted/60 px-3 py-2.5">
                <p className="text-xs text-ink-3">会话模式</p>
                <p className="mt-1 text-ink">
                  {status.data?.stateless ? '无状态（不签发 Session）' : '有状态'}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Wrench className="h-4 w-4 text-primary" /> 开放工具目录（{toolList.length}）
            </CardTitle>
            <CardDescription>
              只读工具直接按权限查询；写入工具需先落草稿或提供幂等键，不包含配置发布能力。
            </CardDescription>
          </CardHeader>
          <CardContent className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {toolList.map((tool) => (
              <div key={tool.name} className="rounded-control border border-line px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-medium text-ink">{tool.name}</span>
                  <StatusTag
                    label={tool.write ? '写入' : '只读'}
                    tone={tool.write ? 'warning' : 'success'}
                  />
                </div>
                <p className="mt-1 text-xs leading-5 text-ink-2">{tool.description}</p>
              </div>
            ))}
            {toolList.length === 0 && <p className="py-4 text-sm text-ink-3">暂无工具目录数据。</p>}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" /> API 密钥管理（{keyList.length}）
            </CardTitle>
            <CardDescription>
              密钥绑定真实员工账号，调用时继承其功能权限、数据范围与字段脱敏规则。
            </CardDescription>
          </div>
          {canWriteKey && (
            <Button size="sm" variant="outline" onClick={() => setIssueDrawerOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> 签发密钥
            </Button>
          )}
        </CardHeader>
        <CardContent>
          <DataTable
            columns={keyColumns}
            data={keyList}
            rowKey={(row) => row.id}
            loading={keys.isLoading}
            emptyTitle="还没有签发 MCP API 密钥"
            emptyDescription="点击「签发 API 密钥」生成个人接入凭证，即可连接外部 MCP 客户端。"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Plug className="h-4 w-4 text-primary" /> 外部 MCP 服务（{serverList.length}）
          </CardTitle>
          <CardDescription>
            外部服务需经配置变更集审核注册，所有出站调用统一通过安全域校验与超时控制。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!canReadServer ? (
            <p className="text-sm text-ink-3">当前账号无权查看外部 MCP 服务清单。</p>
          ) : serverList.length === 0 ? (
            <p className="py-4 text-sm text-ink-3">
              暂无已注册的外部 MCP 服务；管理员可在「配置版本」中提交注册变更集并确认发布。
            </p>
          ) : (
            <div className="space-y-2.5">
              {serverList.map((server) => (
                <div
                  key={server.code}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-line px-3.5 py-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink">{server.name}</span>
                      <code className="font-mono text-xs text-ink-3">{server.code}</code>
                      <StatusTag
                        label={
                          getStatusMeta(server.enabled ? STATUS.ACTIVE : STATUS.INACTIVE).label
                        }
                        tone={getStatusMeta(server.enabled ? STATUS.ACTIVE : STATUS.INACTIVE).tone}
                      />
                      <StatusTag label={`${server.toolCount} 个工具`} tone="info" />
                    </div>
                    <p className="truncate font-mono text-xs text-ink-3">{server.url}</p>
                    <p className="text-xs text-ink-3 num">
                      认证方式：{AUTH_TYPE_LABELS[server.authType] ?? server.authType}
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
                      {discover.isPending ? '发现中…' : '刷新工具目录'}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <FormDrawer
        open={issueDrawerOpen}
        onClose={() => setIssueDrawerOpen(false)}
        title="签发新的 MCP API 密钥"
        description="密钥将绑定当前登录员工身份，签发后请立即复制并妥善保存明文令牌。"
        footer={
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => setIssueDrawerOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!keyName.trim() || createKey.isPending}
              onClick={() => createKey.mutate()}
            >
              {createKey.isPending ? '签发中…' : '确认签发'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="密钥名称" required hint="建议使用客户端名称与用途，便于后续排查与吊销">
            <Input
              value={keyName}
              maxLength={80}
              placeholder="例如：个人工作电脑 MCP 密钥"
              onChange={(event) => setKeyName(event.target.value)}
            />
          </FormField>

          <FormField label="每分钟调用限流（次/分）" hint="建议 60–600，最大 6000">
            <Input
              type="number"
              min={1}
              max={6000}
              value={rateLimitRpm}
              onChange={(event) => setRateLimitRpm(event.target.value)}
            />
          </FormField>

          <FormField
            label="允许调用的工具范围（可选）"
            hint={
              selectedTools.length === 0
                ? '当前未勾选任何项，表示允许调用您权限内的全部工具'
                : `已限定 ${selectedTools.length} 个工具`
            }
          >
            {toolList.length === 0 ? (
              <p className="text-xs text-ink-3">暂无可选工具列表，默认继承全部受控工具。</p>
            ) : (
              <div className="flex flex-wrap gap-2 pt-1">
                {toolList.map((tool) => {
                  const active = selectedTools.includes(tool.name);
                  return (
                    <button
                      key={tool.name}
                      type="button"
                      onClick={() => toggleTool(tool.name)}
                      className={cn(
                        'rounded-control border px-2.5 py-1.5 font-mono text-xs transition-colors',
                        active
                          ? 'border-primary bg-primary/10 font-medium text-primary'
                          : 'border-line bg-surface text-ink-2 hover:bg-muted',
                      )}
                    >
                      {tool.name}
                    </button>
                  );
                })}
              </div>
            )}
          </FormField>
        </div>
      </FormDrawer>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="确认吊销此 MCP 密钥？"
        description="吊销后立即生效，正在使用该密钥的外部客户端调用将被拒绝，且无法恢复。"
        summary={
          revokeTarget
            ? { label: revokeTarget.name, value: revokeTarget.keyId }
            : undefined
        }
        confirmLabel="确认吊销"
        tone="danger"
        loading={revokeKey.isPending}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => {
          if (revokeTarget) revokeKey.mutate(revokeTarget.id);
        }}
      />
    </div>
  );
}
