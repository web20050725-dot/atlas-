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

export const systemApi = {
  bootstrapStatus(): Promise<BootstrapStatus> {
    return http.get<BootstrapStatus>('/system/bootstrap-status');
  },
  bootstrap(input: BootstrapInput): Promise<{ initialized: boolean }> {
    return http.post<{ initialized: boolean }>('/system/bootstrap', input);
  },
  settings(): Promise<SystemSettings> {
    return http.get<SystemSettings>('/system/settings');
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
