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
};
