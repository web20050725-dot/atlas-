import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export const queryKeys = {
  me: ['me'] as const,
  notifications: {
    all: ['notifications'] as const,
    unread: ['notifications', 'unread'] as const,
    list: (params: Record<string, unknown> = {}) => ['notifications', 'list', params] as const,
    robots: ['notifications', 'robots'] as const,
    robotDeliveries: (params: Record<string, unknown> = {}) =>
      ['notifications', 'robots', 'deliveries', params] as const,
  },
  dashboard: ['dashboard'] as const,
  workspace: {
    objects: ['workspace', 'objects'] as const,
    objectSchema: (code: string) => ['workspace', 'object-schema', code] as const,
    records: (code: string, params: Record<string, unknown> = {}) =>
      ['workspace', 'records', code, params] as const,
    record: (code: string, id: string) => ['workspace', 'record', code, id] as const,
  },
  tasks: (params: Record<string, unknown> = {}) => ['tasks', params] as const,
  task: (id: string) => ['task', id] as const,
  org: {
    units: ['org', 'units'] as const,
    people: (params: Record<string, unknown> = {}) => ['org', 'people', params] as const,
    roles: ['org', 'roles'] as const,
  },
  config: {
    all: ['config'] as const,
    objects: ['config', 'objects'] as const,
    forms: ['config', 'forms'] as const,
    form: (code: string) => ['config', 'form', code] as const,
    flows: ['config', 'flows'] as const,
    flow: (code: string) => ['config', 'flow', code] as const,
    flowDraft: (code: string) => ['config', 'flow', code, 'draft'] as const,
    automations: ['config', 'automations'] as const,
    templates: ['config', 'templates'] as const,
    changesets: ['config', 'changesets'] as const,
    mcpServers: ['config', 'mcp-servers'] as const,
  },
  agent: {
    conversation: (mode: string) => ['agent', 'conversation', mode] as const,
    messages: (id: string) => ['agent', 'messages', id] as const,
    profile: ['agent', 'profile'] as const,
    guide: ['agent', 'guide'] as const,
    usage: (params: Record<string, unknown> = {}) => ['agent', 'usage', params] as const,
    missed: ['agent', 'missed'] as const,
    floatingBall: ['agent', 'floating-ball'] as const,
    runs: (params: Record<string, unknown> = {}) => ['agent', 'runs', params] as const,
    run: (id: string) => ['agent', 'run', id] as const,
    guestConfig: ['agent', 'guest-support', 'config'] as const,
    guestStats: ['agent', 'guest-support', 'stats'] as const,
    retrievalSettings: ['kb', 'retrieval-settings'] as const,
    evalCases: (params: Record<string, unknown> = {}) => ['kb', 'eval', 'cases', params] as const,
    evalRuns: (params: Record<string, unknown> = {}) => ['kb', 'eval', 'runs', params] as const,
    evalRun: (id: string) => ['kb', 'eval', 'run', id] as const,
  },
  system: {
    settings: ['system', 'settings'] as const,
    agents: ['system', 'agents'] as const,
    bootstrap: ['system', 'bootstrap'] as const,
    license: ['system', 'license'] as const,
    metrics: ['system', 'metrics'] as const,
    backups: ['system', 'backups'] as const,
    version: ['system', 'version'] as const,
    upgradeJob: (id: string) => ['system', 'upgrade-job', id] as const,
    mcpStatus: ['system', 'mcp', 'status'] as const,
    mcpKeys: ['system', 'mcp', 'keys'] as const,
    mcpServers: ['config', 'mcp-servers'] as const,
  },
  crm: {
    all: ['crm'] as const,
    summary: ['crm', 'summary'] as const,
    publicPool: ['crm', 'public-pool'] as const,
    performance: ['crm', 'performance'] as const,
    records: (objectCode: string) => ['crm', 'records', objectCode] as const,
  },
  hr: {
    all: ['hr'] as const,
    summary: ['hr', 'summary'] as const,
    monthly: (params: Record<string, unknown> = {}) => ['hr', 'monthly', params] as const,
    balances: (params: Record<string, unknown> = {}) => ['hr', 'balances', params] as const,
    ledger: (params: Record<string, unknown> = {}) => ['hr', 'ledger', params] as const,
    distribution: (params: Record<string, unknown> = {}) => ['hr', 'distribution', params] as const,
    records: (objectCode: string) => ['hr', 'records', objectCode] as const,
  },
  h5: (token: string) => ['h5', token] as const,
  collab: {
    all: ['collab'] as const,
    announcements: (params: Record<string, unknown> = {}) =>
      ['collab', 'announcements', params] as const,
    announcement: (id: string) => ['collab', 'announcements', 'detail', id] as const,
    announcementReceipts: (id: string) => ['collab', 'announcements', 'reads', id] as const,
    reportTemplates: ['collab', 'report-templates'] as const,
    reports: (params: Record<string, unknown> = {}) => ['collab', 'reports', params] as const,
    report: (id: string) => ['collab', 'reports', 'detail', id] as const,
    missingReports: (params: Record<string, unknown> = {}) =>
      ['collab', 'reports', 'missing', params] as const,
    schedules: (params: Record<string, unknown> = {}) => ['collab', 'schedules', params] as const,
    schedule: (id: string) => ['collab', 'schedules', 'detail', id] as const,
    projects: ['collab', 'projects'] as const,
    project: (id: string) => ['collab', 'projects', 'detail', id] as const,
    timeline: (id: string) => ['collab', 'projects', 'timeline', id] as const,
    task: (id: string) => ['collab', 'tasks', id] as const,
    docTree: ['collab', 'docs', 'tree'] as const,
    documents: (params: Record<string, unknown> = {}) =>
      ['collab', 'docs', 'documents', params] as const,
    document: (id: string) => ['collab', 'docs', 'document', id] as const,
    documentPreview: (id: string, version?: number) =>
      ['collab', 'docs', 'preview', id, version ?? 0] as const,
    documentVersions: (id: string) => ['collab', 'docs', 'versions', id] as const,
  },
} as const;
