export const STATUS = {
  ACTIVE: 'ACTIVE',
  INACTIVE: 'INACTIVE',
  DRAFT: 'DRAFT',
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  VOIDED: 'VOIDED',
  SENT: 'SENT',
  FAILED: 'FAILED',
  REVOKED: 'REVOKED',
  EXPIRED: 'EXPIRED',
} as const;

export type Status = (typeof STATUS)[keyof typeof STATUS];

export interface OrgUnit {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  type:
    | 'group'
    | 'company'
    | 'dept'
    | 'department'
    | 'factory'
    | 'workshop'
    | 'line'
    | 'team'
    | 'station'
    | 'warehouse';
  leaderName?: string;
  headcount: number;
  status: 'ACTIVE' | 'INACTIVE';
}

export interface Person {
  id: string;
  employeeNo: string;
  name: string;
  mobile: string;
  email?: string;
  orgUnitName: string;
  positionName: string;
  roleNames: string[];
  status: 'ACTIVE' | 'INACTIVE';
  isPrimary: boolean;
}

export interface Role {
  id: string;
  code: string;
  name: string;
  description: string;
  memberCount: number;
  permissions: string[];
  dataScope: 'ALL' | 'ORG' | 'ORG_SUBTREE' | 'DEPT' | 'DEPT_SUBTREE' | 'SELF';
}

export interface MetaObject {
  id: string;
  code: string;
  name: string;
  group: string;
  fieldCount: number;
  recordCount: number;
  status: 'ACTIVE' | 'DRAFT';
  updatedAt: string;
}

export interface FieldSummary {
  code: string;
  name: string;
  type: string;
  required: boolean;
}

export interface FormDefinition {
  code: string;
  name: string;
  version: number;
  fields: FieldSummary[];
  updatedAt: string;
}

export interface FlowSummary {
  id: string;
  code: string;
  name: string;
  objectCode: string;
  version: number;
  status: 'ACTIVE' | 'DRAFT';
  runningCount: number;
  updatedAt: string;
}

export interface AutomationRule {
  id: string;
  code?: string;
  name: string;
  triggerType: string;
  triggerSummary: string;
  actionSummary: string;
  enabled: boolean;
  lastRunAt?: string;
  successRate: number;
}

export interface TemplatePackage {
  id: string;
  code: string;
  name: string;
  category: string;
  version: string;
  description: string;
  installed: boolean;
  includes: string[];
}

export interface ConfigChangeset {
  id: string;
  title: string;
  source: 'ui' | 'template' | 'agent' | 'api' | 'rollback';
  status: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED';
  operatorName: string;
  operations: number;
  createdAt: string;
  publishedAt?: string;
  summary: string;
  baseVersion?: number;
  targetVersion?: number;
}

export interface TodoTask {
  id: string;
  code: string;
  title: string;
  objectCode: string;
  applicantName: string;
  orgUnitName: string;
  amount?: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  currentNode: string;
  createdAt: string;
  urgency: 'normal' | 'urgent';
  fields: Array<{ label: string; value: string }>;
  requiredFields?: Array<{ code: string; label: string }>;
  timeline: Array<{
    id: string;
    title: string;
    operator: string;
    at: string;
    state: 'done' | 'current' | 'waiting';
  }>;
}

export interface ActivityItem {
  id: string;
  title: string;
  description: string;
  actor: string;
  at: string;
  tone: 'info' | 'success' | 'warning';
}

export interface DashboardSummary {
  metrics: Array<{ key: string; label: string; value: number; hint: string; trend: number }>;
  weekly: { labels: string[]; submitted: number[]; approved: number[] };
  categories: Array<{ name: string; value: number }>;
  todos: TodoTask[];
  activities: ActivityItem[];
  channelBinding: { bound: boolean; channel: string; boundAt?: string };
}

export interface AgentProfile {
  id: string;
  name: string;
  description: string;
  status: 'ACTIVE' | 'INACTIVE';
  tools: string[];
  conversations: number;
}

export interface SystemSettings {
  tenantName: string;
  edition: string;
  deployment: string;
  dataRetentionDays: number;
  passwordPolicy: string;
  channels: Array<{ code: string; name: string; enabled: boolean; status: string }>;
}

export interface H5TaskPayload {
  token: string;
  task: TodoTask;
  expiresAt: string;
  allowedActions: Array<'approve' | 'reject'>;
}
