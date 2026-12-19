import { downloadFile, http } from '@/lib/http';
import type { AgentProfile, H5TaskPayload, SystemSettings } from '@/types/domain';

export interface BootstrapStatus {
  initialized: boolean;
  tenantName?: string;
  version: string;
}

export interface BootstrapInput {
  tenantName: string;
  adminName: string;
  adminUsername: string;
  adminPassword: string;
}

export interface ModelPresetView {
  id: string;
  name: string;
  baseUrl: string;
  chatModel: string;
  backupChatModel?: string;
  embeddingModel?: string;
  embeddingDim?: number;
}

export interface ModelSettingsView {
  baseUrl: string;
  chatModel: string;
  embeddingModel?: string | null;
  embeddingDim?: number | null;
  activeEmbeddingDim?: number;
  timeoutMs: number;
  preset?: string;
  maxRetries?: number;
  hasApiKey: boolean;
  apiKeyMasked?: string;
  backup?: {
    baseUrl: string;
    chatModel: string;
    timeoutMs: number;
    hasApiKey: boolean;
    apiKeyMasked?: string;
  };
  presets?: ModelPresetView[];
  updatedAt?: string;
}

export interface ModelSettingsSaveInput {
  baseUrl: string;
  chatModel: string;
  embeddingModel?: string | null;
  embeddingDim?: number | null;
  timeoutMs?: number;
  apiKey?: string | null;
  preset?: string | null;
  maxRetries?: number;
  backupBaseUrl?: string | null;
  backupChatModel?: string | null;
  backupTimeoutMs?: number;
  backupApiKey?: string | null;
}

export const systemApi = {
  modelSettings(): Promise<ModelSettingsView> {
    return http
      .get<{ category?: string; values?: ModelSettingsView } | ModelSettingsView>(
        '/system/settings/model',
      )
      .then((result) => {
        if (result && 'values' in result && result.values) {
          return result.values;
        }
        return (result as ModelSettingsView) ?? {
          baseUrl: '',
          chatModel: '',
          timeoutMs: 20000,
          hasApiKey: false,
        };
      });
  },
  updateModelSettings(
    input: ModelSettingsSaveInput,
  ): Promise<{ settings: ModelSettingsView; embeddingChanged: boolean; reembedQueued: boolean }> {
    return http.put<{ settings: ModelSettingsView; embeddingChanged: boolean; reembedQueued: boolean }>(
      '/system/settings/model',
      input,
    );
  },
  testModel(input: {
    baseUrl: string;
    chatModel: string;
    timeoutMs?: number;
    apiKey?: string | null;
  }): Promise<{ ok: boolean; latencyMs: number; model?: string; message: string }> {
    return http.post<{ ok: boolean; latencyMs: number; model?: string; message: string }>(
      '/system/settings/model/test',
      input,
    );
  },
  bootstrapStatus(): Promise<BootstrapStatus> {
    return http.get<BootstrapStatus>('/system/bootstrap-status');
  },
  bootstrap(input: BootstrapInput): Promise<{ initialized: boolean }> {
    return http.post<{ initialized: boolean }>('/system/bootstrap', {
      companyName: input.tenantName,
      adminName: input.adminName,
      adminUsername: input.adminUsername,
      adminPassword: input.adminPassword,
    });
  },
  settings(): Promise<SystemSettings> {
    // 服务端按 category 返回设置；这里聚合成设置页需要的视图模型
    return Promise.all([
      http
        .get<{ category: string; values: Record<string, unknown> }>('/system/settings/general')
        .catch(() => ({ category: 'general', values: {} as Record<string, unknown> })),
      http
        .get<{ schedule: string; retention: number }>('/system/settings/backup')
        .catch(() => ({ schedule: '', retention: 0 })),
      http.get<Record<string, unknown>>('/channels/status').catch(() => null),
    ]).then(([general, backup, channel]) => {
      const values = (general.values ?? {}) as Record<string, unknown>;
      const text = (key: string, fallback: string): string => {
        const value = values[key];
        return typeof value === 'string' && value.length > 0 ? value : fallback;
      };
      return {
        tenantName: text('tenantName', '—'),
        edition: text('edition', '私有化版'),
        deployment: text('deployment', 'Docker Compose'),
        dataRetentionDays: Number(backup.retention ?? 0),
        passwordPolicy: text('passwordPolicy', '至少 10 位，含大写、小写与数字'),
        channels: channel
          ? [
              {
                code: String(channel.channelType ?? 'wechat_clawbot'),
                name: 'OpenClaw 微信通道',
                enabled: Boolean(channel.enabled),
                status: channel.connected ? '已连接' : '未连接',
              },
            ]
          : [],
      } as SystemSettings;
    });
  },
  agents(): Promise<AgentProfile[]> {
    return http.get<AgentProfile[]>('/agent/agents');
  },
  h5Task(token: string): Promise<H5TaskPayload> {
    return http.get<H5TaskPayload>(`/channels/h5/${token}`);
  },
  h5Action(
    token: string,
    input: { action: 'approve' | 'reject'; comment?: string },
  ): Promise<{ status: 'APPROVED' | 'REJECTED' }> {
    return http.post<{ status: 'APPROVED' | 'REJECTED' }>(`/channels/h5/${token}/action`, input);
  },
};

export interface LicenseStatus {
  mode: 'trial' | 'licensed' | 'grace' | 'expired';
  customerName: string | null;
  maxActiveUsers: number;
  activeHumanUsers: number;
  enabledModules: string[];
  expiresAt: string | null;
  trialEndsAt: string | null;
  graceEndsAt: string | null;
  daysRemaining: number;
  expiringSoon: boolean;
  canWrite: boolean;
  canAddUsers: boolean;
  machineFingerprint: string;
  licenseInstalledAt: string | null;
}

export interface SystemMetrics {
  onlineUsers: number;
  queueBacklog: number;
  queue: Record<string, number>;
  errors24h: number;
  disk: { path: string; totalBytes: number; freeBytes: number; usedPercent: number };
  lastBackup: {
    id: string;
    filename: string;
    status: string;
    createdAt: string;
  } | null;
  channels: Array<{ channelType: string; status: string; count: number }>;
  license: {
    mode: string;
    maxActiveUsers: number;
    activeHumanUsers: number;
    expiresAt: string | null;
    daysRemaining: number;
  };
  checkedAt: string;
}

export interface BackupView {
  id: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  status: string;
  errorMessage: string | null;
  createdAt: string;
}

export interface UpgradeJob {
  id: string;
  uploadId: string;
  version: string | null;
  status: string;
  stage: string;
  message: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface McpToolDescriptor {
  name: string;
  title: string;
  description: string;
  write: boolean;
  inputSchema: Record<string, unknown>;
}

export interface McpStatus {
  endpoint: string;
  transport: string;
  stateless: boolean;
  protocolVersions: string[];
  defaultProtocolVersion: string;
  serverInfo: { name: string; version?: string };
  tools: McpToolDescriptor[];
}

export interface McpApiKey {
  id: string;
  name: string;
  keyId: string;
  userId: string;
  userName?: string;
  username?: string;
  allowedTools: string[];
  rateLimitRpm: number;
  status: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface McpExternalServer {
  code: string;
  name: string;
  url: string;
  transport: string;
  authType: string;
  authHeaderName: string | null;
  hasAuthToken: boolean;
  enabled: boolean;
  timeoutMs: number;
  toolPrefix: string | null;
  toolCount: number;
  tools: Array<{ name: string; description: string }>;
  lastDiscoveredAt: string | null;
  updatedAt: string;
}

export const mcpApi = {
  status(): Promise<McpStatus> {
    return http.get<McpStatus>('/mcp/status');
  },
  keys(): Promise<{ items: McpApiKey[] }> {
    return http.get<{ items: McpApiKey[] }>('/mcp/keys');
  },
  createKey(input: {
    name: string;
    allowedTools?: string[];
    rateLimitRpm?: number;
    expiresAt?: string;
  }): Promise<{ key: McpApiKey; token: string }> {
    return http.post<{ key: McpApiKey; token: string }>('/mcp/keys', input);
  },
  revokeKey(id: string): Promise<{ key: McpApiKey }> {
    return http.post<{ key: McpApiKey }>(`/mcp/keys/${id}/revoke`, {});
  },
  servers(): Promise<{ items: McpExternalServer[] }> {
    return http.get<{ items: McpExternalServer[] }>('/mcp/servers');
  },
  discoverServer(
    code: string,
  ): Promise<{ code: string; tools: Array<{ name: string; description: string }> }> {
    return http.post<{ code: string; tools: Array<{ name: string; description: string }> }>(
      '/mcp/servers/discover',
      { code },
    );
  },
};

export const operationsApi = {
  license(): Promise<LicenseStatus> {
    return http.get<LicenseStatus>('/system/license');
  },
  importLicense(licenseKey: string): Promise<LicenseStatus> {
    return http.post<LicenseStatus>('/system/license', { licenseKey });
  },
  metrics(): Promise<SystemMetrics> {
    return http.get<SystemMetrics>('/system/metrics');
  },
  backups(): Promise<{ items: BackupView[] }> {
    return http.get<{ items: BackupView[] }>('/system/backups');
  },
  updateBackupSettings(input: { schedule: string; retention: number }): Promise<{
    settings: { schedule: string; retention: number };
    changeset: { id: string; status: string };
  }> {
    // 备份计划走 PUT /system/settings/backup，服务端内部生成变更集，不直写配置表
    return http.put<{
      settings: { schedule: string; retention: number };
      changeset: { id: string; status: string };
    }>('/system/settings/backup', input);
  },
  createBackup(): Promise<BackupView> {
    return http.post<BackupView>('/system/backups', {});
  },
  restoreBackup(id: string, password: string): Promise<{ restored: boolean }> {
    return http.post<{ restored: boolean }>(`/system/backups/${id}/restore`, { password });
  },
  version(): Promise<Record<string, unknown>> {
    return http.get<Record<string, unknown>>('/system/version');
  },
  initUpgrade(input: {
    filename: string;
    totalSize: number;
    totalParts: number;
    sha256: string;
    signature: string;
    version?: string;
  }): Promise<{ uploadId: string; partSize: number; totalParts: number }> {
    return http.post('/system/upgrade/uploads', input);
  },
  uploadUpgradePart(uploadId: string, partNo: number, chunk: ArrayBuffer): Promise<unknown> {
    return http.put(`/system/upgrade/uploads/${uploadId}/${partNo}`, chunk, {
      headers: { 'content-type': 'application/octet-stream' },
      maxBodyLength: Infinity,
      timeout: 120_000,
    });
  },
  completeUpgrade(uploadId: string, sha256: string): Promise<{ verified: boolean }> {
    return http.post(`/system/upgrade/uploads/${uploadId}/complete`, { sha256 });
  },
  applyUpgrade(uploadId: string): Promise<UpgradeJob> {
    return http.post<UpgradeJob>('/system/upgrade/apply', { uploadId });
  },
  upgradeJob(jobId: string): Promise<UpgradeJob> {
    return http.get<UpgradeJob>(`/system/upgrade/jobs/${jobId}`);
  },
  downloadBackup(id: string, filename: string): Promise<void> {
    return downloadFile(`/system/backups/${id}/download`, filename);
  },
  exportDiagnostics(): Promise<void> {
    return downloadFile('/system/diagnostics/export', 'atlas-diagnostics.json');
  },
};
