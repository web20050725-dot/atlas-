import { http } from '@/lib/http';

export interface CrmSummary {
  enabled: boolean;
  counts: Record<string, number>;
  pool: { public: number; private: number };
  holdings: number;
  maxHold: number;
  settings: {
    recycleDays: number;
    maxHold: number;
    autoRecycleEnabled: boolean;
    followupReminderEnabled: boolean;
  };
  recentLogs: CrmPoolLog[];
}

export interface CrmPoolLog {
  id: string;
  recordId: string;
  action: 'claim' | 'release' | 'recycle' | 'convert' | string;
  fromUserName: string | null;
  toUserName: string | null;
  actorName: string | null;
  reason: string | null;
  createdAt: string;
}

export interface CrmPublicCustomer {
  id: string;
  title: string;
  serialNo: string | null;
  data: Record<string, unknown>;
  version: number;
  updatedAt: string;
}

export interface CrmPublicPool {
  items: CrmPublicCustomer[];
  holdings: number;
  maxHold: number;
  recycleDays: number;
  recentLogs: CrmPoolLog[];
}

export interface CrmDuplicateResult {
  count: number;
  duplicates: Array<{
    objectCode: string;
    recordId: string;
    title: string;
    matchedFields: string[];
    phone: string | null;
    poolStatus: string | null;
  }>;
  checked: { phone: string | null; name: string | null; taxNo: string | null };
}

export interface CrmRecordView {
  id: string;
  objectCode: string;
  serialNo: string | null;
  title: string;
  status: string;
  version: number;
  data: Record<string, unknown>;
  ownerUserId: string | null;
  ownerOrgId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CrmRecordQueryResult {
  items: CrmRecordView[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CrmLeadConvertResult {
  leadId: string;
  customerId: string;
  contactId: string | null;
  opportunityId: string | null;
  duplicate: boolean;
}

export interface CrmPerformance {
  summary: {
    contractCount: number;
    contractAmount: number;
    paidAmount: number;
    unpaidAmount: number;
  };
  funnel: Array<{ stage: string; label: string; count: number; amount: number }>;
  deptRanking: Array<{
    orgId: string | null;
    orgName: string;
    contractCount: number;
    contractAmount: number;
    paidAmount: number;
    unpaidAmount: number;
    collectionRate: number;
  }>;
  userRanking: Array<{
    userId: string | null;
    userName: string;
    contractCount: number;
    contractAmount: number;
    paidAmount: number;
    unpaidAmount: number;
    collectionRate: number;
  }>;
  scope: { unrestricted: boolean; orgIds: string[] };
}

export const crmApi = {
  summary() {
    return http.get<CrmSummary>('/plugins/plugin_crm/summary');
  },
  publicPool() {
    return http.get<CrmPublicPool>('/plugins/plugin_crm/public-pool');
  },
  checkDuplicates(payload: { phone?: string; name?: string; taxNo?: string; excludeId?: string }) {
    return http.post<CrmDuplicateResult>('/plugins/plugin_crm/duplicates/check', payload);
  },
  claimCustomer(id: string) {
    return http.post<{ customer: CrmRecordView; holdings: number; maxHold: number }>(
      `/plugins/plugin_crm/customers/${id}/claim`,
    );
  },
  releaseCustomer(id: string, reason?: string) {
    return http.post<{ customer: CrmRecordView }>(
      `/plugins/plugin_crm/customers/${id}/release`,
      reason ? { reason } : {},
    );
  },
  convertLead(id: string, payload: Record<string, unknown> = {}) {
    return http.post<CrmLeadConvertResult>(`/plugins/plugin_crm/leads/${id}/convert`, payload);
  },
  performance() {
    return http.get<CrmPerformance>('/plugins/plugin_crm/performance');
  },
  queryRecords(
    objectCode: string,
    body: { page?: number; pageSize?: number; q?: string } = {},
  ) {
    return http.post<CrmRecordQueryResult>(`/records/${objectCode}/query`, {
      page: body.page ?? 1,
      pageSize: body.pageSize ?? 100,
      ...(body.q ? { q: body.q } : {}),
    });
  },
  createRecord(
    objectCode: string,
    payload: { data: Record<string, unknown>; submit?: boolean },
  ) {
    return http.post<CrmRecordView>(`/records/${objectCode}`, {
      data: payload.data,
      submit: payload.submit ?? false,
    });
  },
};