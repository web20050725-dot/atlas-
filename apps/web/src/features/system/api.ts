import { http } from '@/lib/http';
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
