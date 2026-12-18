import { http } from '@/lib/http';

export type AgentMode = 'qa' | 'action' | 'config';

export interface AgentConversation {
  id: string;
  mode: AgentMode;
  channel: string;
  summary?: string | null;
  focusJson?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentCard {
  type?: string;
  [key: string]: unknown;
}

export interface DraftAttachment {
  fileId: string;
  filename: string;
  size?: number;
  mimeType?: string;
}

export interface DraftEditableField {
  code: string;
  label: string;
  type: 'text' | 'number' | 'date';
  value: string | number;
  required?: boolean;
}

export interface UploadedFileResult {
  id: string;
  filename: string;
  size?: number;
  mimeType?: string;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string | null;
  cardJson?: AgentCard | null;
  createdAt: string;
}

export interface AgentChatResult {
  messageId: string;
  answer: string;
  citations: Array<{ title: string; section?: string }>;
  images?: Array<{ url: string; title: string; sectionTitle?: string; alt?: string }>;
  usage: null | {
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    model: string;
  };
  degraded: boolean;
  guardHits: { invalidCitations: number[]; redactedTitles: string[] };
  card?: AgentCard;
}

export interface AgentOnboarding {
  status: 'not_started' | 'in_progress' | 'completed';
  step: number;
  answers: {
    industry?: string;
    scale?: string;
    departments?: string[];
    priorities?: string[];
  };
  changesetId?: string;
  completedAt?: string;
}

export interface AgentProfile {
  profile: Record<string, unknown>;
  onboarding: AgentOnboarding;
}

export interface GuideTask {
  id: string;
  code: string;
  module: string;
  title: string;
  kind: string;
  priority: number;
  estMinutes: number;
  dependsOn: string[];
  payloadJson?: Record<string, unknown>;
  evidenceJson?: Record<string, unknown> | null;
  status: 'pending' | 'done' | 'skipped';
  doneAt?: string | null;
}

export interface GuideMap {
  modules: Array<{ code: string; name: string; total: number; done: number; percent: number }>;
  tasks: GuideTask[];
  next: GuideTask[];
}

export interface AgentUsage {
  calls: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  avgLatencyMs: number;
  byModel: Array<{
    model: string;
    calls: number;
    promptTokens: number;
    completionTokens: number;
  }>;
}

export interface KbMissedQuery {
  id: string;
  question: string;
  channel: string;
  resolved: boolean;
  createdAt: string;
}

export interface KbMissedList {
  items: KbMissedQuery[];
  total: number;
}

export interface AgentRunStep {
  type: string;
  at?: string;
  provider?: string;
  model?: string;
  attempt?: number;
  ok?: boolean;
  status?: number | null;
  latencyMs?: number;
  delayMs?: number;
  error?: string;
  reason?: string;
  [key: string]: unknown;
}

export interface AgentRun {
  id: string;
  conversationId: string | null;
  messageId: string | null;
  mode: string;
  channel: string;
  status: 'running' | 'succeeded' | 'degraded' | 'failed';
  inputSummary: string | null;
  stepsJson: AgentRunStep[];
  model: string | null;
  failoverUsed: boolean;
  toolCallCount: number;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AgentRunSummary {
  total: number;
  succeeded: number;
  degraded: number;
  failed: number;
  failover: number;
  avgLatencyMs: number;
  promptTokens: number;
  completionTokens: number;
}

export interface AgentRunList {
  items: AgentRun[];
  total: number;
  summary: AgentRunSummary;
}

export interface GuestSupportConfig {
  shareKey: string;
  enabled: boolean;
  title: string;
  welcome: string;
  rateLimitRpm: number;
  blockedWords: string[];
  updatedAt?: string;
}

export interface GuestSupportLog {
  id: string;
  visitorId: string | null;
  question: string;
  answer: string | null;
  blocked: boolean;
  blockReason: string | null;
  hitCount: number;
  createdAt: string;
}

export interface GuestSupportStats {
  shareKey: string;
  enabled: boolean;
  total: number;
  blocked: number;
  today: number;
  last7Days: Array<{ date: string; count: number; blocked: number }>;
  recent: GuestSupportLog[];
}

export interface FloatingBallConfig {
  enabled: boolean;
  label: string;
  mode: 'auto' | 'qa' | 'action' | 'config';
  hiddenPaths: string[];
}

export interface GuestPublicConfig {
  shareKey: string;
  title: string;
  welcome: string;
}

export interface GuestPublicCitation {
  index: number;
  docId: string;
  title: string;
  category: 'public_external';
  sectionTitle: string;
  imageUrl?: string;
}

export interface GuestPublicImage {
  url: string;
  docId: string;
  title: string;
  sectionTitle: string;
  alt?: string;
}

export interface GuestPublicAnswer {
  answer: string;
  citations: GuestPublicCitation[];
  images?: GuestPublicImage[];
  hitCount: number;
  degraded: boolean;
}

export interface KbRetrievalSettings {
  ocrPolicy: 'auto' | 'caption_only' | 'full';
  screenshotScoreFactor: number;
  queryRewriteEnabled: boolean;
  rerankEnabled: boolean;
  visionEnabled: boolean;
  ocrTimeoutMs: number;
}

export interface KbEvalCase {
  id: string;
  question: string;
  expectedDocIds: string[];
  expectedKeywords: string[];
  topK: number;
  createdAt: string;
}

export interface KbEvalCaseResult {
  caseId: string;
  question: string;
  hit: boolean;
  recallAtK: number;
  citationCompliant: boolean;
  latencyMs: number;
  expectedDocIds: string[];
  expectedKeywords: string[];
  hits: Array<{ docId: string; title: string; sectionTitle: string; score: number; kind?: string }>;
  error?: string;
}

export interface KbEvalRunMetrics {
  hitRate: number;
  recallAtK: number;
  citationComplianceRate: number;
  avgLatencyMs: number;
}

export interface KbEvalComparison {
  previousRunId: string | null;
  previousCreatedAt: string | null;
  previous: KbEvalRunMetrics | null;
  delta: KbEvalRunMetrics | null;
}

export interface KbEvalRunSummary {
  id: string;
  status: string;
  totalCases: number;
  hitCount: number;
  hitRate: number;
  recallAtK: number;
  citationComplianceRate: number;
  avgLatencyMs: number;
  createdAt: string;
}

export interface KbEvalRunDetail extends KbEvalRunSummary {
  report: { metrics: KbEvalRunMetrics; cases: KbEvalCaseResult[] };
  comparison: KbEvalComparison;
}

export const guestPublicApi = {
  config(shareKey: string): Promise<GuestPublicConfig> {
    return http.get<GuestPublicConfig>(`/public/guest-support/${encodeURIComponent(shareKey)}`);
  },
  ask(
    shareKey: string,
    input: { question: string; visitorId?: string },
  ): Promise<GuestPublicAnswer> {
    return http.post<GuestPublicAnswer>(
      `/public/guest-support/${encodeURIComponent(shareKey)}/ask`,
      input,
    );
  },
};

export const agentApi = {
  createConversation(
    mode: AgentMode,
    channel = 'web',
    focus?: Record<string, unknown>,
  ): Promise<AgentConversation> {
    return http.post<AgentConversation>('/agent/conversations', {
      mode,
      channel,
      ...(focus ? { focus } : {}),
    });
  },
  messages(conversationId: string): Promise<{ items: AgentMessage[] }> {
    return http.get<{ items: AgentMessage[] }>(`/agent/conversations/${conversationId}/messages`);
  },
  chat(
    conversationId: string,
    content: string,
    focus?: Record<string, unknown>,
  ): Promise<AgentChatResult> {
    return http.post<AgentChatResult>(
      `/agent/conversations/${conversationId}/chat`,
      { content, ...(focus ? { focus } : {}) },
      { headers: { Accept: 'application/json' } },
    );
  },
  confirmActionDraft(draftId: string): Promise<unknown> {
    return http.post<unknown>(`/agent/action-drafts/${draftId}/confirm`);
  },
  updateActionDraft(
    draftId: string,
    input: { data?: Record<string, unknown>; attachments?: DraftAttachment[] },
  ): Promise<{ draftId: string; status: string; card: AgentCard }> {
    return http.patch<{ draftId: string; status: string; card: AgentCard }>(
      `/agent/action-drafts/${draftId}`,
      input,
    );
  },
  recreateActionDraft(
    draftId: string,
  ): Promise<{ draftId: string; status: string; answer: string; card: AgentCard }> {
    return http.post<{ draftId: string; status: string; answer: string; card: AgentCard }>(
      `/agent/action-drafts/${draftId}/recreate`,
    );
  },
  uploadFile(file: File): Promise<UploadedFileResult> {
    const form = new FormData();
    form.append('file', file);
    return http.post<UploadedFileResult>('/files/upload', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  profile(): Promise<AgentProfile> {
    return http.get<AgentProfile>('/agent/profile');
  },
  updateProfile(input: Record<string, unknown>): Promise<AgentProfile> {
    return http.patch<AgentProfile>('/agent/profile', input);
  },
  guideMap(): Promise<GuideMap> {
    return http.get<GuideMap>('/agent/guide/map');
  },
  skipGuideTask(code: string): Promise<{ task: GuideTask; map: GuideMap }> {
    return http.post<{ task: GuideTask; map: GuideMap }>(`/agent/guide/tasks/${code}/skip`);
  },
  usage(params: { from?: string; to?: string; mode?: AgentMode } = {}): Promise<AgentUsage> {
    return http.get<AgentUsage>('/agent/usage', { params });
  },
  missedQueries(pageSize = 20): Promise<KbMissedList> {
    return http.get<KbMissedList>('/kb/missed-queries', {
      params: { resolved: false, page: 1, pageSize },
    });
  },
  resolveMissed(id: string): Promise<{ resolved: true }> {
    return http.patch<{ resolved: true }>(`/kb/missed-queries/${id}`);
  },
  runs(
    params: {
      page?: number;
      pageSize?: number;
      mode?: string;
      status?: string;
      from?: string;
      to?: string;
    } = {},
  ): Promise<AgentRunList> {
    return http.get<AgentRunList>('/agent/runs', { params });
  },
  run(id: string): Promise<AgentRun> {
    return http.get<AgentRun>(`/agent/runs/${id}`);
  },
  guestConfig(): Promise<GuestSupportConfig> {
    return http.get<GuestSupportConfig>('/agent/guest-support/config');
  },
  updateGuestConfig(input: {
    enabled: boolean;
    title: string;
    welcome: string;
    rateLimitRpm: number;
    blockedWords: string[];
  }): Promise<GuestSupportConfig> {
    return http.put<GuestSupportConfig>('/agent/guest-support/config', input);
  },
  rotateGuestKey(): Promise<GuestSupportConfig> {
    return http.post<GuestSupportConfig>('/agent/guest-support/rotate-key', {});
  },
  guestStats(): Promise<GuestSupportStats> {
    return http.get<GuestSupportStats>('/agent/guest-support/stats');
  },
  floatingBall(): Promise<FloatingBallConfig> {
    return http.get<FloatingBallConfig>('/agent/floating-ball');
  },
  updateFloatingBall(input: FloatingBallConfig): Promise<FloatingBallConfig> {
    return http.put<FloatingBallConfig>('/agent/floating-ball', input);
  },
  retrievalSettings(): Promise<KbRetrievalSettings> {
    return http.get<KbRetrievalSettings>('/kb/retrieval-settings');
  },
  updateRetrievalSettings(input: Partial<KbRetrievalSettings>): Promise<KbRetrievalSettings> {
    return http.put<KbRetrievalSettings>('/kb/retrieval-settings', input);
  },
  evalCases(params: { page?: number; pageSize?: number } = {}): Promise<{
    items: KbEvalCase[];
    total: number;
  }> {
    return http.get<{ items: KbEvalCase[]; total: number }>('/kb/eval/cases', { params });
  },
  createEvalCase(input: {
    question: string;
    expectedDocIds?: string[];
    expectedKeywords?: string[];
    topK?: number;
  }): Promise<KbEvalCase> {
    return http.post<KbEvalCase>('/kb/eval/cases', input);
  },
  deleteEvalCase(id: string): Promise<{ deleted: true }> {
    return http.delete<{ deleted: true }>(`/kb/eval/cases/${id}`);
  },
  evalRuns(params: { page?: number; pageSize?: number } = {}): Promise<{
    items: KbEvalRunSummary[];
    total: number;
  }> {
    return http.get<{ items: KbEvalRunSummary[]; total: number }>('/kb/eval/runs', { params });
  },
  runEval(input: { caseIds?: string[]; topK?: number } = {}): Promise<KbEvalRunDetail> {
    return http.post<KbEvalRunDetail>('/kb/eval/runs', input);
  },
  evalRun(id: string): Promise<KbEvalRunDetail> {
    return http.get<KbEvalRunDetail>(`/kb/eval/runs/${id}`);
  },
};
