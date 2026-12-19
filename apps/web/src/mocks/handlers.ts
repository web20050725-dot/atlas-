import { delay, http, HttpResponse } from 'msw';
import type { LoginRequest } from '@atlas/shared-types';
import type { FormSchema } from '@atlas/form-core';
import type { FlowDefinition } from '@atlas/flow-core';
import { collabHandlers } from './collabHandlers';
import { hrHandlers } from './hrHandlers';
import { bizHandlers } from './bizHandlers';
import {
  agents,
  automations,
  changesets,
  dashboardSummary,
  demoUser,
  flows,
  forms,
  invalidCredentials,
  metaObjects,
  mockMeta,
  orgUnits,
  people,
  roles,
  systemSettings,
  templates,
  todos,
  unauthorized,
} from './data';
import {
  reimbursementFlowDefinition,
  reimbursementFlowDraft,
  reimbursementFormSchema,
} from './schemas';

const MOCK_SESSION_KEY = 'atlas.mock.logged-in';
let loggedIn = globalThis.localStorage?.getItem(MOCK_SESSION_KEY) === '1';
let initialized = false;
let mockConfigVersion = demoUser.configVersion;

type MockDraftField = {
  code: string;
  label: string;
  type: 'text' | 'number' | 'date';
  value: string | number;
  required?: boolean;
};

type MockDraftAttachment = {
  fileId: string;
  filename: string;
  size?: number;
  mimeType?: string;
};

type MockDraftEntry = {
  draftId: string;
  conversationId: string;
  objectCode: string;
  objectName: string;
  summary: string;
  serialPrefix: string;
  fields: MockDraftField[];
  attachments: MockDraftAttachment[];
  expiresAt: string;
  expired?: boolean;
};

function buildMockDraftSummary(entry: Pick<MockDraftEntry, 'objectName' | 'fields' | 'attachments'>) {
  const parts = [entry.objectName];
  for (const field of entry.fields) {
    if (field.value === '' || field.value === null || field.value === undefined) continue;
    if (/amount/.test(field.code)) parts.push(`金额 ${field.value} 元`);
    else if (field.code === 'days') parts.push(`${field.value} 天`);
    else parts.push(`${field.label}：${field.value}`);
  }
  if (entry.attachments.length > 0) parts.push(`附件 ${entry.attachments.length} 个`);
  return parts.join(' · ');
}

function toMockDraftCard(entry: MockDraftEntry) {
  return {
    type: 'action_draft',
    draftId: entry.draftId,
    intent: entry.serialPrefix === 'SP' ? 'approve' : 'create_record',
    objectCode: entry.objectCode,
    objectName: entry.objectName,
    summary: entry.summary,
    fields: entry.fields,
    attachments: entry.attachments,
    missingFields: [],
    expired: Boolean(entry.expired),
    expiresAt: entry.expiresAt,
  };
}

const conversationModes = new Map<string, 'qa' | 'action' | 'config'>();
const pendingMockDrafts = new Map<string, MockDraftEntry>();
const latestDraftByConversation = new Map<string, string>();
const submittedMockRecords: Array<{
  serialNo: string;
  objectName: string;
  summary: string;
  node: string;
}> = [];

type MockRawChangeset = {
  id: string;
  title: string;
  source: string;
  status: 'draft' | 'validated' | 'applied' | 'rejected';
  opsJson: Array<Record<string, unknown>>;
  createdByName: string;
  createdAt: string;
  appliedAt: string | null;
  impactJson: { summary: string };
  baseVersion: number;
  targetVersion: number | null;
};

const STATUS_TO_RAW: Record<string, MockRawChangeset['status']> = {
  APPROVED: 'applied',
  PENDING: 'validated',
  DRAFT: 'draft',
  REJECTED: 'rejected',
};

const mockChangesets: MockRawChangeset[] = changesets.map((item, idx) => ({
  id: item.id,
  title: item.title,
  source: item.source,
  status: STATUS_TO_RAW[item.status] ?? 'draft',
  opsJson: Array.from({ length: Math.max(1, item.operations) }, (_, opIdx) => ({
    op: `mock.op.${opIdx + 1}`,
  })),
  createdByName: item.operatorName,
  createdAt: item.createdAt,
  appliedAt: item.publishedAt ?? null,
  impactJson: { summary: item.summary },
  baseVersion: Math.max(1, mockConfigVersion - (changesets.length - idx)),
  targetVersion: item.status === 'APPROVED' ? mockConfigVersion : null,
}));

const mockOrgUnits = orgUnits.map((u) => ({ ...u }));
const mockPeople = people.map((p) => ({ ...p, roleNames: [...p.roleNames] }));
const mockRoles = roles.map((r) => ({ ...r, permissions: [...r.permissions] }));
const mockMetaObjects = metaObjects.map((o) => ({ ...o }));
const mockForms = forms.map((f) => ({ ...f, fields: f.fields.map((fld) => ({ ...fld })) }));
const mockFlows = flows.map((f) => ({ ...f }));
const mockCustomSchemas = new Map<string, FormSchema>();
const mockCustomFlowDefs = new Map<string, FlowDefinition>();

function getLiveSchema(code: string): FormSchema {
  const saved = mockCustomSchemas.get(code);
  if (saved) return JSON.parse(JSON.stringify(saved)) as FormSchema;
  const base = forms.some((f) => f.code === code) ? schemaFor(code) : workspaceSchemaFor(code);
  return JSON.parse(JSON.stringify(base)) as FormSchema;
}

function getLiveFlowDef(code: string): FlowDefinition {
  const saved = mockCustomFlowDefs.get(code);
  if (saved) return JSON.parse(JSON.stringify(saved)) as FlowDefinition;
  const base = code === 'expense_approval' ? reimbursementFlowDraft : flowFor(code);
  return JSON.parse(JSON.stringify(base)) as FlowDefinition;
}

function applyMockAtomicOps(ops: Array<Record<string, unknown>>): void {
  for (const op of ops) {
    const opName = String(op.op ?? '');
    if (opName === 'org.unit.create') {
      const parent = op.parentCode
        ? mockOrgUnits.find((u) => u.code === String(op.parentCode))
        : null;
      const leader = op.leaderId ? mockPeople.find((p) => p.id === String(op.leaderId)) : null;
      mockOrgUnits.push({
        id: `org-${Date.now().toString(36)}-${mockOrgUnits.length + 1}`,
        parentId: parent?.id ?? mockOrgUnits[0]?.id ?? null,
        code: String(op.code ?? `unit_${Date.now().toString(36)}`),
        name: String(op.name ?? '新组织'),
        type: String(op.typeCode ?? 'dept') as (typeof orgUnits)[number]['type'],
        leaderName: leader?.name,
        headcount: 0,
        status: 'ACTIVE',
      });
    } else if (opName === 'org.unit.update') {
      const target = mockOrgUnits.find((u) => u.code === String(op.code));
      const patch = (op.patch ?? {}) as { name?: string; leaderId?: string | null };
      if (target) {
        if (typeof patch.name === 'string' && patch.name.trim()) target.name = patch.name.trim();
        if (patch.leaderId) {
          const leader = mockPeople.find((p) => p.id === patch.leaderId);
          if (leader) target.leaderName = leader.name;
        }
      }
    } else if (opName === 'org.unit.archive') {
      const target = mockOrgUnits.find((u) => u.code === String(op.code));
      if (target) target.status = 'INACTIVE';
    } else if (opName === 'object.create') {
      const code = String(op.code ?? `obj_${Date.now().toString(36)}`);
      const name = String(op.name ?? code);
      const schema = (op.schema ?? {
        fields: [{ code: 'title', name: '标题', type: 'text', required: true }],
      }) as FormSchema;
      if (!mockMetaObjects.some((o) => o.code === code)) {
        mockMetaObjects.unshift({
          id: `obj-${Date.now().toString(36)}`,
          code,
          name,
          group: String(op.groupName ?? '企业办公'),
          fieldCount: schema.fields.length,
          recordCount: 0,
          status: 'ACTIVE',
          updatedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
        });
      }
      mockCustomSchemas.set(code, schema);
      if (!mockForms.some((f) => f.code === code)) {
        mockForms.unshift({
          code,
          name: `${name}表单`,
          version: 1,
          updatedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
          fields: schema.fields.map((f) => ({
            code: f.code,
            name: f.name,
            type: f.type as (typeof forms)[number]['fields'][number]['type'],
            required: Boolean(f.required),
          })),
        });
      }
    } else if (opName === 'field.add') {
      const objectCode = String(op.objectCode ?? '');
      const field = op.field as FormSchema['fields'][number] | undefined;
      if (objectCode && field) {
        const schema = getLiveSchema(objectCode);
        if (!schema.fields.some((f) => f.code === field.code)) {
          schema.fields.push(field);
        }
        if (schema.layout?.groups?.[0] && !schema.layout.groups[0].items.includes(field.code)) {
          schema.layout.groups[0].items.push(field.code);
        }
        mockCustomSchemas.set(objectCode, schema);
        const obj = mockMetaObjects.find((o) => o.code === objectCode);
        if (obj) obj.fieldCount = schema.fields.filter((f) => !f.hidden).length;
        const formDef = mockForms.find((f) => f.code === objectCode);
        if (formDef) {
          formDef.version += 1;
          formDef.fields = schema.fields
            .filter((f) => !f.hidden)
            .map((f) => ({
              code: f.code,
              name: f.name,
              type: f.type as (typeof forms)[number]['fields'][number]['type'],
              required: Boolean(f.required),
            }));
        }
      }
    } else if (opName === 'field.update') {
      const objectCode = String(op.objectCode ?? '');
      const fieldCode = String(op.fieldCode ?? '');
      const patch = (op.patch ?? {}) as Partial<FormSchema['fields'][number]>;
      if (objectCode && fieldCode) {
        const schema = getLiveSchema(objectCode);
        schema.fields = schema.fields.map((f) =>
          f.code === fieldCode ? { ...f, ...patch } : f,
        );
        mockCustomSchemas.set(objectCode, schema);
      }
    } else if (opName === 'field.hide') {
      const objectCode = String(op.objectCode ?? '');
      const fieldCode = String(op.fieldCode ?? '');
      if (objectCode && fieldCode) {
        const schema = getLiveSchema(objectCode);
        schema.fields = schema.fields.map((f) =>
          f.code === fieldCode ? { ...f, hidden: true } : f,
        );
        if (schema.layout?.groups?.[0]) {
          schema.layout.groups[0].items = schema.layout.groups[0].items.filter(
            (c) => c !== fieldCode,
          );
        }
        mockCustomSchemas.set(objectCode, schema);
      }
    } else if (opName === 'layout.update') {
      const objectCode = String(op.objectCode ?? '');
      const layout = op.layout as FormSchema['layout'] | undefined;
      if (objectCode && layout) {
        const schema = getLiveSchema(objectCode);
        schema.layout = layout;
        mockCustomSchemas.set(objectCode, schema);
      }
    } else if (opName === 'flow.upsert') {
      const code = String(op.code ?? '');
      const name = String(op.name ?? code);
      const objectCode = String(op.objectCode ?? 'expense_reimbursement');
      const definition = op.definition as FlowDefinition | undefined;
      if (code && definition) {
        mockCustomFlowDefs.set(code, definition);
        const existing = mockFlows.find((f) => f.code === code);
        if (existing) {
          existing.name = name;
          existing.version += 1;
          existing.status = 'ACTIVE';
          existing.updatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
        } else {
          mockFlows.unshift({
            id: `flow-${Date.now().toString(36)}`,
            code,
            name,
            objectCode,
            version: 1,
            status: 'ACTIVE',
            runningCount: 0,
            updatedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
          });
        }
      }
    }
  }
}

const mockNotifications = [
  {
    id: 'noti-1',
    category: 'todo' as const,
    title: '你有 1 条待审批报销单',
    card: {
      body: '李娜提交了「12 月客户拜访差旅报销」（1,280 元），等待财务复核。',
      link: '/flow/tasks',
    },
    isRead: false,
    readAt: null as string | null,
    createdAt: '2026-12-18T08:15:00.000Z',
  },
  {
    id: 'noti-2',
    category: 'system' as const,
    title: '配置版本已更新',
    card: {
      body: '费用报销表单已生效，如需恢复可随时在配置版本页一键撤回。',
      link: '/system/changesets',
    },
    isRead: true,
    readAt: '2026-12-17T10:00:00.000Z',
    createdAt: '2026-12-17T09:50:00.000Z',
  },
];

let mockFloatingBall = {
  enabled: false,
  label: 'Atlas 助手',
  mode: 'action' as const,
  hiddenPaths: ['/login', '/setup'],
};

type MockRecordRow = {
  id: string;
  objectCode: string;
  serialNo: string;
  title: string;
  status: string;
  flowStatus: string;
  flowSummary: {
    instanceId: string;
    status: string;
    currentNodeName: string;
  } | null;
  data: Record<string, unknown>;
  subtables?: Record<string, Array<Record<string, unknown>>>;
  createdAt: string;
};

const mockWorkspaceRecords: MockRecordRow[] = [
  {
    id: 'rec-exp-1',
    objectCode: 'expense_reimbursement',
    serialNo: 'BX-20261218-0001',
    title: '出差高铁票与住宿报销',
    status: 'submitted',
    flowStatus: 'running',
    flowSummary: {
      instanceId: 'inst-exp-1',
      status: 'running',
      currentNodeName: '财务经理复核',
    },
    data: {
      title: '出差高铁票与住宿报销',
      category: 'travel',
      amount: 1280,
      expenseDate: '2026-12-17',
      reason: '上海客户拜访高铁与住宿费用',
    },
    createdAt: '2026-12-18 09:20',
  },
];

function workspaceSchemaFor(code: string): FormSchema {
  if (code === 'expense_reimbursement' || code === 'office_expense') {
    return reimbursementFormSchema;
  }
  if (code === 'purchase_order' || code === 'office_purchase_req') {
    return {
      fields: [
        { code: 'title', name: '采购物品及用途', type: 'text', required: true },
        { code: 'amount', name: '预计金额（元）', type: 'number', required: true },
        { code: 'expectedDate', name: '期望到货日期', type: 'date', required: false },
        { code: 'reason', name: '补充说明', type: 'textarea', required: false },
      ],
    };
  }
  if (code === 'production_work_order' || code === 'mfg_production_report') {
    return {
      fields: [
        { code: 'line', name: '产线 / 班组', type: 'text', required: true },
        { code: 'good_qty', name: '合格数量', type: 'number', required: true },
        { code: 'defect_qty', name: '不良数量', type: 'number', required: false },
        { code: 'defect_reason', name: '不良原因', type: 'text', required: false },
      ],
    };
  }
  return {
    fields: [
      { code: 'title', name: '申请事由', type: 'text', required: true },
      { code: 'days', name: '天数 / 数量', type: 'number', required: false },
      { code: 'reason', name: '详细说明', type: 'textarea', required: false },
    ],
  };
}

let mockModelSettings = {
  preset: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  chatModel: 'deepseek-chat',
  embeddingModel: 'text-embedding-3-small',
  embeddingDim: 1536,
  timeoutMs: 30000,
  maxRetries: 1,
  hasApiKey: true,
  apiKeyMasked: 'sk-******demo',
  updatedAt: '2026-12-18T08:00:00.000Z',
};

function setLoggedIn(value: boolean): void {
  loggedIn = value;
  if (value) {
    globalThis.localStorage?.setItem(MOCK_SESSION_KEY, '1');
  } else {
    globalThis.localStorage?.removeItem(MOCK_SESSION_KEY);
  }
}

function ok<T>(data: T, status = 200) {
  return HttpResponse.json({ data, meta: mockMeta }, { status });
}

function schemaFor(code: string): FormSchema {
  if (code === 'expense_reimbursement') return reimbursementFormSchema;
  const definition = forms.find((item) => item.code === code);
  return {
    fields:
      definition?.fields.map((field) => ({
        code: field.code,
        name: field.name,
        type: field.type === 'lookup' ? 'text' : field.type === 'money' ? 'money' : 'text',
        required: field.required,
        config:
          field.type === 'select'
            ? { options: [{ value: 'OPTION_A', label: '选项 A' }] }
            : undefined,
      })) ?? [],
  };
}

function flowFor(code: string): FlowDefinition {
  return code === 'expense_approval' ? reimbursementFlowDefinition : reimbursementFlowDefinition;
}

export const handlers = [
  ...hrHandlers,
  ...bizHandlers,
  http.post('/api/v1/auth/login', async ({ request }) => {
    const body = (await request.json()) as LoginRequest;
    await delay(180);
    if (body.username !== 'admin' || body.password !== 'atlas123') {
      return HttpResponse.json(invalidCredentials, { status: 401 });
    }
    setLoggedIn(true);
    return ok({ user: demoUser, csrfToken: 'mock-csrf-token' });
  }),

  http.get('/api/v1/me', async () => {
    await delay(80);
    if (!loggedIn) {
      return HttpResponse.json(unauthorized, { status: 401 });
    }
    return ok(demoUser);
  }),

  http.post('/api/v1/auth/change-password', async ({ request }) => {
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as { currentPassword?: string; newPassword?: string };
    if (body.currentPassword !== 'atlas123') {
      return HttpResponse.json(
        { error: { code: 'AUTH_INVALID_CREDENTIALS', message: '当前密码不正确' } },
        { status: 400 },
      );
    }
    if (!body.newPassword || body.newPassword.length < 12) {
      return HttpResponse.json(
        { error: { code: 'VALIDATION_FAILED', message: '新密码至少 12 位' } },
        { status: 400 },
      );
    }
    return ok({ ...demoUser, mustChangePassword: false });
  }),

  http.post('/api/v1/auth/logout', async () => {
    setLoggedIn(false);
    return ok(null);
  }),

  http.get('/api/v1/system/bootstrap-status', async () => {
    await delay(80);
    return ok({
      initialized,
      tenantName: initialized ? systemSettings.tenantName : undefined,
      version: '0.1.0',
    });
  }),

  http.post('/api/v1/system/bootstrap', async ({ request }) => {
    const body = (await request.json()) as {
      tenantName?: string;
      adminName?: string;
      adminUsername?: string;
    };
    await delay(500);
    if (!body.tenantName || !body.adminName || !body.adminUsername) {
      return HttpResponse.json(
        { error: { code: 'VALIDATION_FAILED', message: '请完整填写企业与管理账号信息' } },
        { status: 400 },
      );
    }
    initialized = true;
    setLoggedIn(true);
    return ok({ initialized: true });
  }),

  http.get('/api/v1/dashboard/summary', async () => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(dashboardSummary);
  }),

  http.get('/api/v1/flow/tasks', async ({ request }) => {
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const url = new URL(request.url);
    const status = url.searchParams.get('status') ?? '';
    const keyword = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const page = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '20');
    const filtered = todos.filter((item) => {
      const matchesStatus = !status || item.status === status;
      const matchesKeyword =
        !keyword ||
        item.title.toLowerCase().includes(keyword) ||
        item.code.toLowerCase().includes(keyword) ||
        item.applicantName.toLowerCase().includes(keyword);
      return matchesStatus && matchesKeyword;
    });
    const start = (page - 1) * pageSize;
    return ok({
      items: filtered.slice(start, start + pageSize),
      total: filtered.length,
      page,
      pageSize,
    });
  }),

  http.post('/api/v1/flow/tasks/:id/action', async ({ params, request }) => {
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as { action: 'approve' | 'reject'; comment?: string };
    const task = todos.find((item) => item.id === params.id);
    if (!task) {
      return HttpResponse.json(
        { error: { code: 'RESOURCE_NOT_FOUND', message: '任务不存在' } },
        { status: 404 },
      );
    }
    task.status = body.action === 'approve' ? 'APPROVED' : 'REJECTED';
    task.currentNode = body.action === 'approve' ? '已通过' : '已驳回';
    task.timeline = task.timeline.map((item) =>
      item.state === 'current'
        ? {
            ...item,
            state: 'done' as const,
            at: '刚刚',
            title: body.action === 'approve' ? `${item.title} · 通过` : `${item.title} · 驳回`,
            operator: demoUser.name,
          }
        : item,
    );
    return ok(task);
  }),

  http.get('/api/v1/flow/tasks/:id', async ({ params }) => {
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const task = todos.find((item) => item.id === params.id);
    return task
      ? ok(task)
      : HttpResponse.json(
          { error: { code: 'RESOURCE_NOT_FOUND', message: '任务不存在' } },
          { status: 404 },
        );
  }),

  http.post('/api/v1/channels/bind', async () => {
    await delay(250);
    return ok({ bound: true, channel: '微信（OpenClaw）', boundAt: '2026-12-08 09:10' });
  }),

  http.get('/api/v1/channels/h5/:token', async ({ params }) => {
    await delay(120);
    const task = todos.find((item) => item.id === 'task-2');
    if (!task || params.token !== 'claw-token') {
      return HttpResponse.json(
        { error: { code: 'AUTH_FORBIDDEN', message: '链接已失效或无权访问' } },
        { status: 403 },
      );
    }
    return ok({
      token: params.token,
      task,
      expiresAt: '2026-12-08 12:05',
      allowedActions: ['approve', 'reject'],
    });
  }),

  http.post('/api/v1/channels/h5/:token/action', async ({ params, request }) => {
    await delay(180);
    const task = todos.find((item) => item.id === 'task-2');
    if (!task || params.token !== 'claw-token') {
      return HttpResponse.json(
        { error: { code: 'AUTH_FORBIDDEN', message: '链接已失效或无权访问' } },
        { status: 403 },
      );
    }
    const body = (await request.json()) as { action?: 'approve' | 'reject' };
    const status = body.action === 'reject' ? 'REJECTED' : 'APPROVED';
    task.status = status;
    task.currentNode = status === 'APPROVED' ? '已通过' : '已驳回';
    return ok({ status });
  }),

  http.get('/api/v1/org/units', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(mockOrgUnits);
  }),

  http.get('/api/v1/org/tree', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      items: mockOrgUnits.map((unit) => ({
        ...unit,
        typeCode: unit.type,
        status: unit.status === 'ACTIVE' ? 'active' : 'inactive',
      })),
    });
  }),

  http.get('/api/v1/org/users', async ({ request }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const url = new URL(request.url);
    const keyword = (url.searchParams.get('keyword') ?? '').toLowerCase();
    const status = (url.searchParams.get('status') ?? '').toUpperCase();
    const filtered = mockPeople
      .filter(
        (person) =>
          (!status || person.status === status) &&
          (!keyword ||
            person.name.toLowerCase().includes(keyword) ||
            person.employeeNo.toLowerCase().includes(keyword) ||
            person.orgUnitName.toLowerCase().includes(keyword)),
      )
      .map((person) => ({
        ...person,
        phone: person.mobile,
        status: person.status === 'ACTIVE' ? 'active' : 'inactive',
        employments: [
          {
            orgUnitName: person.orgUnitName,
            positionName: person.positionName,
            roleNames: person.roleNames,
          },
        ],
      }));
    return ok({ items: filtered });
  }),

  http.post('/api/v1/org/users', async ({ request }) => {
    await delay(140);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as {
      username: string;
      name: string;
      phone?: string;
      employeeNo?: string;
      employments?: Array<{ orgUnitId: string }>;
      roleIds?: string[];
    };
    const orgId = body.employments?.[0]?.orgUnitId;
    const orgUnit = mockOrgUnits.find((u) => u.id === orgId) ?? mockOrgUnits[0];
    const assignedRoles = mockRoles.filter((r) => (body.roleIds ?? []).includes(r.id));
    for (const r of assignedRoles) r.memberCount += 1;
    if (orgUnit) orgUnit.headcount += 1;
    const created = {
      id: `user-${Date.now().toString(36)}`,
      employeeNo: body.employeeNo || `A${1000 + mockPeople.length + 1}`,
      name: body.name,
      mobile: body.phone || '—',
      orgUnitName: orgUnit?.name ?? '总部',
      positionName: assignedRoles[0]?.name ?? '员工',
      roleNames: assignedRoles.map((r) => r.name),
      status: 'ACTIVE' as const,
      isPrimary: true,
    };
    mockPeople.unshift(created);
    return ok(created, 201);
  }),

  http.patch('/api/v1/org/users/:id', async ({ params, request }) => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const target = mockPeople.find((p) => p.id === params.id);
    if (!target) {
      return HttpResponse.json({ error: { code: 'NOT_FOUND', message: '员工不存在' } }, { status: 404 });
    }
    const body = (await request.json()) as {
      name?: string;
      phone?: string;
      employeeNo?: string;
      status?: 'active' | 'disabled';
    };
    if (body.name) target.name = body.name;
    if (body.phone !== undefined) target.mobile = body.phone || '—';
    if (body.employeeNo !== undefined) target.employeeNo = body.employeeNo || '—';
    if (body.status) target.status = body.status === 'active' ? 'ACTIVE' : 'INACTIVE';
    return ok(target);
  }),

  http.put('/api/v1/org/users/:id/employments', async ({ params, request }) => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const target = mockPeople.find((p) => p.id === params.id);
    const body = (await request.json()) as { employments?: Array<{ orgUnitId: string }> };
    const orgUnit = mockOrgUnits.find((u) => u.id === body.employments?.[0]?.orgUnitId);
    if (target && orgUnit) target.orgUnitName = orgUnit.name;
    return ok({ ok: true });
  }),

  http.post('/api/v1/iam/roles/:id/assignments', async ({ params, request }) => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const role = mockRoles.find((r) => r.id === params.id);
    const body = (await request.json()) as { subjectId?: string };
    const person = mockPeople.find((p) => p.id === body.subjectId);
    if (role) role.memberCount += 1;
    if (role && person && !person.roleNames.includes(role.name)) {
      person.roleNames.push(role.name);
      person.positionName = role.name;
    }
    return ok({ ok: true });
  }),

  http.get('/api/v1/iam/roles', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      items: mockRoles.map((role) => ({
        id: role.id,
        code: role.code,
        name: role.name,
        description: role.description,
        isBuiltin: role.code === 'super_admin' || role.code === 'employee',
        isConfigAdmin: role.code === 'super_admin' || role.code === 'config_admin',
        status: 'active',
        permissionCount: role.permissions.length,
        assignmentCount: role.memberCount,
      })),
    });
  }),

  http.get('/api/v1/iam/roles/:id', async ({ params }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const role = mockRoles.find((item) => item.id === params.id) ?? mockRoles[0];
    if (!role) {
      return HttpResponse.json(
        { error: { code: 'NOT_FOUND', message: '角色不存在' } },
        { status: 404 },
      );
    }
    return ok({
      role: {
        id: role.id,
        code: role.code,
        name: role.name,
        description: role.description,
        isBuiltin: role.code === 'super_admin' || role.code === 'employee',
        isConfigAdmin: role.code === 'super_admin' || role.code === 'config_admin',
        status: 'active',
        permissionCount: role.permissions.length,
        assignmentCount: role.memberCount,
      },
      permissions: role.permissions,
      dataScopes: [],
      fieldPermissions: [],
      assignments: [],
    });
  }),

  http.get('/api/v1/iam/permissions/catalog', async () => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const catalog = Array.from(new Set(mockRoles.flatMap((item) => item.permissions)));
    return ok({ items: catalog });
  }),

  http.get('/api/v1/meta/objects', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      items: mockMetaObjects.map((obj) => ({
        ...obj,
        groupName: obj.group,
        permissions: { read: true, create: true, update: true },
      })),
    });
  }),

  http.get('/api/v1/meta/objects/:code', async ({ params }) => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const code = String(params.code);
    const obj = mockMetaObjects.find((item) => item.code === code) ?? mockMetaObjects[0];
    return ok({
      code: obj?.code ?? code,
      name: obj?.name ?? code,
      groupName: obj?.group ?? '常用单据',
      schema: getLiveSchema(code),
      permissions: { read: true, create: true, update: true },
    });
  }),

  http.post('/api/v1/records/:objectCode/query', async ({ params, request }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const objectCode = String(params.objectCode);
    const body = (await request.json()) as { q?: string };
    const q = (body.q ?? '').trim().toLowerCase();
    const items = mockWorkspaceRecords.filter(
      (rec) =>
        rec.objectCode === objectCode &&
        (!q ||
          rec.title.toLowerCase().includes(q) ||
          rec.serialNo.toLowerCase().includes(q) ||
          JSON.stringify(rec.data).toLowerCase().includes(q)),
    );
    return ok({ items, total: items.length, page: 1, pageSize: 30 });
  }),

  http.post('/api/v1/records/:objectCode', async ({ params, request }) => {
    await delay(160);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const objectCode = String(params.objectCode);
    const body = (await request.json()) as {
      data?: Record<string, unknown>;
      subtables?: Record<string, Array<Record<string, unknown>>>;
      submit?: boolean;
    };
    const data = body.data ?? {};
    const submit = body.submit !== false;
    const prefix = objectCode.includes('expense')
      ? 'BX'
      : objectCode.includes('purchase')
        ? 'CG'
        : objectCode.includes('production')
          ? 'BG'
          : 'SQ';
    const serialNo = `${prefix}-20261218-${String(mockWorkspaceRecords.length + 1).padStart(4, '0')}`;
    const id = `rec-${Date.now()}`;
    const title = String(data.title ?? data.reason ?? data.line ?? `${prefix} 申请单`);
    const created: MockRecordRow = {
      id,
      objectCode,
      serialNo,
      title,
      status: submit ? 'submitted' : 'draft',
      flowStatus: submit ? 'running' : 'draft',
      flowSummary: submit
        ? {
            instanceId: `inst-${id}`,
            status: 'running',
            currentNodeName: '部门负责人审批',
          }
        : null,
      data,
      subtables: body.subtables,
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
    };
    mockWorkspaceRecords.unshift(created);
    return ok(created, 201);
  }),

  http.get('/api/v1/records/:objectCode/:id', async ({ params }) => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const found = mockWorkspaceRecords.find((item) => item.id === params.id);
    if (!found) {
      return HttpResponse.json(
        { error: { code: 'NOT_FOUND', message: '申请记录不存在' } },
        { status: 404 },
      );
    }
    return ok(found);
  }),

  http.post('/api/v1/flow/instances/:id/withdraw', async ({ params }) => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const found = mockWorkspaceRecords.find(
      (item) => item.flowSummary?.instanceId === params.id,
    );
    if (found) {
      found.status = 'withdrawn';
      found.flowStatus = 'withdrawn';
      if (found.flowSummary) {
        found.flowSummary.status = 'withdrawn';
        found.flowSummary.currentNodeName = '已撤回';
      }
    }
    return ok({ status: 'withdrawn' });
  }),

  http.get('/api/v1/meta/forms', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(mockForms);
  }),

  http.get('/api/v1/meta/forms/:code', async ({ params }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const code = String(params.code);
    const definition = mockForms.find((item) => item.code === code) ?? mockForms[0];
    return ok({ definition, schema: getLiveSchema(code) });
  }),

  http.get('/api/v1/flow/definitions', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(mockFlows);
  }),

  http.get('/api/v1/flow/defs', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      items: mockFlows.map((item) => ({
        ...item,
        status: item.status === 'ACTIVE' ? 'published' : 'draft',
      })),
    });
  }),

  http.get('/api/v1/flow/definitions/:code/draft', async ({ params }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(getLiveFlowDef(String(params.code)));
  }),

  http.get('/api/v1/flow/definitions/:code', async ({ params }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(getLiveFlowDef(String(params.code)));
  }),

  http.get('/api/v1/flow/defs/:code', async ({ params }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(getLiveFlowDef(String(params.code)));
  }),

  http.get('/api/v1/automation/rules', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(automations);
  }),

  http.get('/api/v1/automations', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      items: automations.map((rule) => ({
        id: rule.id,
        code: rule.id,
        name: rule.name,
        triggerType: rule.triggerSummary,
        actions: [{ type: rule.actionSummary }],
        enabled: rule.enabled,
        lastRunAt: rule.lastRunAt,
      })),
    });
  }),

  http.get('/api/v1/templates', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(templates);
  }),

  http.get('/api/v1/config/changesets', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({ items: mockChangesets });
  }),

  http.post('/api/v1/config/changesets', async ({ request }) => {
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as {
      title?: string;
      ops?: Array<Record<string, unknown>>;
      operations?: Array<Record<string, unknown>>;
      autoApply?: boolean;
    };
    const ops = Array.isArray(body.ops) ? body.ops : Array.isArray(body.operations) ? body.operations : [];
    if (!body.title || ops.length === 0) {
      return HttpResponse.json(
        { error: { code: 'VALIDATION_FAILED', message: '修改标题与内容不能为空' } },
        { status: 400 },
      );
    }
    const baseVersion = mockConfigVersion;
    const applied = Boolean(body.autoApply);
    if (applied) mockConfigVersion += 1;
    const created: MockRawChangeset = {
      id: `c-${Date.now()}`,
      title: body.title,
      source: 'ui',
      status: applied ? 'applied' : 'draft',
      opsJson: ops,
      createdByName: demoUser.name,
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
      appliedAt: applied ? new Date().toISOString().slice(0, 16).replace('T', ' ') : null,
      impactJson: { summary: applied ? '已自动发布生效' : '草稿待发布' },
      baseVersion,
      targetVersion: applied ? mockConfigVersion : null,
    };
    mockChangesets.unshift(created);
    return ok({
      changeset: created,
      id: created.id,
      status: applied ? 'APPROVED' : 'DRAFT',
      configVersion: mockConfigVersion,
    });
  }),

  http.post('/api/v1/config/changesets/:id/apply', async ({ params }) => {
    await delay(220);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const target = mockChangesets.find((item) => item.id === params.id);
    mockConfigVersion += 1;
    const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
    if (target) {
      applyMockAtomicOps(target.opsJson);
      target.status = 'applied';
      target.appliedAt = now;
      target.targetVersion = mockConfigVersion;
      return ok(target);
    }
    const created: MockRawChangeset = {
      id: String(params.id),
      title: '配置修改',
      source: 'agent',
      status: 'applied',
      opsJson: [{ op: 'flow.node.update' }],
      createdByName: demoUser.name,
      createdAt: now,
      appliedAt: now,
      impactJson: { summary: '已发布生效' },
      baseVersion: mockConfigVersion - 1,
      targetVersion: mockConfigVersion,
    };
    mockChangesets.unshift(created);
    return ok(created);
  }),

  http.post('/api/v1/config/versions/:version/rollback', async ({ params }) => {
    await delay(200);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const targetVersion = Number(params.version ?? Math.max(1, mockConfigVersion - 1));
    const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const created: MockRawChangeset = {
      id: `c-rb-${Date.now().toString().slice(-4)}`,
      title: `回滚配置到 v${targetVersion}`,
      source: 'rollback',
      status: 'draft',
      opsJson: [{ op: 'config.rollback', targetVersion }],
      createdByName: demoUser.name,
      createdAt: now,
      appliedAt: null,
      impactJson: { summary: `恢复至历史版本 v${targetVersion}，确认发布后立即还原` },
      baseVersion: mockConfigVersion,
      targetVersion: null,
    };
    mockChangesets.unshift(created);
    return ok({ changeset: created });
  }),

  http.post('/api/v1/agent/conversations', async ({ request }) => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as { mode?: string; channel?: string };
    const mode: 'qa' | 'action' | 'config' =
      body.mode === 'config' ? 'config' : body.mode === 'action' ? 'action' : 'qa';
    const id = `conv-${mode}-${Date.now()}`;
    conversationModes.set(id, mode);
    return ok({
      id,
      mode,
      channel: body.channel ?? 'web',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }),

  http.get('/api/v1/agent/conversations/:id/messages', async () => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({ items: [] });
  }),

  http.post('/api/v1/agent/conversations/:id/chat', async ({ params, request }) => {
    await delay(240);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as { content?: string };
    const content = (body.content ?? '').trim();
    const convId = String(params.id ?? '');
    const mode =
      conversationModes.get(convId) ??
      (convId.includes('config') ? 'config' : convId.includes('action') ? 'action' : 'qa');
    const emptyGuard = { invalidCitations: [], redactedTitles: [] };
    const isGreeting = /^(你好|您好|在吗|hi|hello|你能干嘛|你会什么|怎么用|帮帮我)[？?！!。]*$/i.test(
      content,
    );

    if (mode === 'config') {
      if (isGreeting) {
        return ok({
          messageId: `m-${Date.now()}`,
          answer:
            '你好，我是配置助手。我可以帮你调整审批流程、隐藏或设置必填字段、查看启用进度或撤回刚做的修改。你可以直接说「采购 5000 元以下别给总经理批」或「改回上一版」。',
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
        });
      }
      if (/确认发布/.test(content)) {
        const latestDraftCs = mockChangesets.find((item) => item.status === 'draft');
        if (latestDraftCs) {
          applyMockAtomicOps(latestDraftCs.opsJson);
          mockConfigVersion += 1;
          latestDraftCs.status = 'applied';
          latestDraftCs.appliedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
          latestDraftCs.targetVersion = mockConfigVersion;
          return ok({
            messageId: `m-${Date.now()}`,
            answer: `已发布「${latestDraftCs.title}」（当前版本 v${mockConfigVersion}），刷新相关页面即可生效；如需恢复可点击「一键撤回」。`,
            citations: [],
            usage: null,
            degraded: false,
            guardHits: emptyGuard,
            card: {
              type: 'config_published',
              changesetId: latestDraftCs.id,
              configVersion: mockConfigVersion,
            },
          });
        }
      }
      if (/改回|撤回|回滚|恢复|退回上一版/.test(content)) {
        const rbId = `c-rb-${Date.now().toString().slice(-4)}`;
        const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
        const rbTarget = Math.max(1, mockConfigVersion - 1);
        mockChangesets.unshift({
          id: rbId,
          title: `恢复至上一版本（v${rbTarget}）`,
          source: 'rollback',
          status: 'draft',
          opsJson: [{ op: 'config.rollback', targetVersion: rbTarget }],
          createdByName: demoUser.name,
          createdAt: now,
          appliedAt: null,
          impactJson: { summary: `将配置恢复到 v${rbTarget}` },
          baseVersion: mockConfigVersion,
          targetVersion: null,
        });
        return ok({
          messageId: `m-${Date.now()}`,
          answer: `已为你生成恢复草稿「恢复至上一版本（v${rbTarget}）」。确认发布后会立即恢复，不会影响已完成的审批单。`,
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: {
            type: 'config_changeset',
            changesetId: rbId,
            title: `恢复至上一版本（v${rbTarget}）`,
            source: 'rollback',
            changes: [{ label: '恢复目标版本', before: `当前 v${mockConfigVersion}`, after: `历史版本 v${rbTarget}` }],
            impact: { affectedRecords: 0, runningFlows: 2, affectedUsers: 5, warnings: [] },
          },
        });
      }
      if (/完善度|还缺什么|启用进度/.test(content)) {
        return ok({
          messageId: `m-${Date.now()}`,
          answer: '当前启用进度：组织与人员 100%，流程与审批 67%，知识库 50%，报表看板 0%。建议下一步：上传差旅报销制度。',
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
        });
      }
      if (/加一个.*(车间|部门|产线|班组|仓库)|新增.*(车间|部门|产线|班组|仓库)/.test(content)) {
        const match = /(?:加一个|新增一个|新增|加个)\s*[「『"“]?([^「『」』"”\s，,。]+(?:车间|部门|产线|班组|仓库))/.exec(
          content,
        );
        const unitName = match?.[1] ?? '喷涂车间';
        const typeCode = /车间/.test(unitName) ? 'workshop' : /产线/.test(unitName) ? 'line' : 'dept';
        const csId = `c-${Date.now().toString().slice(-4)}`;
        const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
        const title = `新增组织「${unitName}」`;
        mockChangesets.unshift({
          id: csId,
          title,
          source: 'agent',
          status: 'draft',
          opsJson: [{ op: 'org.unit.create', code: `org_${Date.now().toString(36).slice(-4)}`, name: unitName, typeCode }],
          createdByName: demoUser.name,
          createdAt: now,
          appliedAt: null,
          impactJson: { summary: title },
          baseVersion: mockConfigVersion,
          targetVersion: null,
        });
        return ok({
          messageId: `m-${Date.now()}`,
          answer: `已生成待发布修改「${title}」，确认发布后将立即出现在组织架构树中。`,
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: {
            type: 'config_changeset',
            changesetId: csId,
            title,
            source: 'agent',
            changes: [{ label: '新增组织/车间', before: '无', after: unitName }],
            impact: { affectedRecords: 0, runningFlows: 0, affectedUsers: 0, warnings: [] },
          },
        });
      }
      if (/加一个.*字段|新增.*字段/.test(content)) {
        const match = /(?:加一个|新增一个|新增|加个)\s*[「『"“]?([^「『」』"”\s，,。必填选填文本数字日期]+?)[」』"”]?(?:必填|选填|文本|数字|日期)*字段/.exec(
          content,
        );
        const fieldName = match?.[1] ?? '项目编号';
        const required = /必填/.test(content);
        const csId = `c-${Date.now().toString().slice(-4)}`;
        const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
        const title = `费用报销单：新增字段「${fieldName}」`;
        mockChangesets.unshift({
          id: csId,
          title,
          source: 'agent',
          status: 'draft',
          opsJson: [
            {
              op: 'field.add',
              objectCode: 'expense_reimbursement',
              field: {
                code: `f_${Date.now().toString(36).slice(-4)}`,
                name: fieldName,
                type: 'text',
                required,
              },
            },
          ],
          createdByName: demoUser.name,
          createdAt: now,
          appliedAt: null,
          impactJson: { summary: title },
          baseVersion: mockConfigVersion,
          targetVersion: null,
        });
        return ok({
          messageId: `m-${Date.now()}`,
          answer: `已生成待发布修改「${title}」，确认发布后员工在「发起申请」填写报销单时就会看到该字段。`,
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: {
            type: 'config_changeset',
            changesetId: csId,
            title,
            source: 'agent',
            changes: [
              { label: `新增字段「${fieldName}」`, before: '无', after: required ? '必填文本' : '选填文本' },
            ],
            impact: { affectedRecords: 0, runningFlows: 0, affectedUsers: 18, warnings: [] },
          },
        });
      }
      if (/采购|总经理|老板|字段|隐藏|必填|改名/.test(content)) {
        const csId = `c-${Date.now().toString().slice(-4)}`;
        const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
        const isUndo = /改掉|取消.*不用|恢复.*总经理/.test(content);
        const isField = /字段|凭证号|隐藏|必填/.test(content);
        const title = isUndo
          ? '采购审批流：恢复 5000 元以下由总经理审批'
          : isField
            ? '费用报销单：调整付款凭证号字段'
            : '采购审批流：5000 元以下不经过总经理';
        const changes = isUndo
          ? [{ label: '采购金额 < 5000 元', before: '跳过总经理审批', after: '需要总经理审批' }]
          : isField
            ? [
                {
                  label: '付款凭证号字段',
                  before: /隐藏/.test(content) ? '显示' : '选填',
                  after: /隐藏/.test(content) ? '隐藏' : '必填',
                },
              ]
            : [{ label: '采购金额 < 5000 元', before: '部门经理 → 总经理', after: '仅部门经理审批' }];
        mockChangesets.unshift({
          id: csId,
          title,
          source: 'agent',
          status: 'draft',
          opsJson: [{ op: 'flow.node.update' }],
          createdByName: demoUser.name,
          createdAt: now,
          appliedAt: null,
          impactJson: { summary: title },
          baseVersion: mockConfigVersion,
          targetVersion: null,
        });
        return ok({
          messageId: `m-${Date.now()}`,
          answer: `已生成待发布修改「${title}」，确认发布前不会影响线上使用。`,
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: {
            type: 'config_changeset',
            changesetId: csId,
            title,
            source: 'agent',
            changes,
            impact: { affectedRecords: 12, runningFlows: 3, affectedUsers: 5, warnings: [] },
          },
        });
      }
      return ok({
        messageId: `m-${Date.now()}`,
        answer:
          '我已收到你的需求。在当前演示环境下，你可以直接试试说「采购 5000 元以下别给总经理批」「把付款凭证号字段设为必填」「看完善度地图」或「改回上一版」。',
        citations: [],
        usage: null,
        degraded: false,
        guardHits: emptyGuard,
      });
    }

    if (mode === 'action') {
      if (/^load_tools(?:\s+|$)/i.test(content)) {
        return ok({
          messageId: `m-${Date.now()}`,
          answer: '已为你找到 2 个可用的外部扩展工具，直接点击按钮即可调用，无需输入命令。',
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: {
            type: 'external_tools',
            tools: [
              {
                serverCode: 'erp_sync',
                name: '查询供应商开票信息',
                description: '从财务 ERP 实时拉取供应商税号与开票抬头',
                readOnlyHint: true,
              },
              {
                serverCode: 'wms_query',
                name: '查询原料实时库存',
                description: '按物料编码查看各仓库可用库存余额',
                readOnlyHint: true,
              },
            ],
          },
        });
      }
      if (/^call_tool\s+(\S+)\s+(\S+)/i.test(content)) {
        const matched = /^call_tool\s+(\S+)\s+(\S+)/i.exec(content);
        const toolName = matched?.[2] ?? '外部工具';
        return ok({
          messageId: `m-${Date.now()}`,
          answer: `已完成「${toolName}」查询。`,
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: {
            type: 'external_tool_result',
            serverCode: matched?.[1] ?? 'erp_sync',
            toolName,
            result: { 状态: '正常', 查询结果: '当前可用库存 420 件，供应商开票抬头已校验' },
          },
        });
      }
      if (isGreeting) {
        return ok({
          messageId: `m-${Date.now()}`,
          answer:
            '你好，我是办事助手！我可以帮你发起报销/请假/报工、查审批进度或审批待办。你可以直接说「报销昨天打车去机场 86 元」「请假 2 天」或「我的报销到哪了」。',
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
        });
      }
      const latestConvDraftId = latestDraftByConversation.get(convId);
      const latestConvDraft = latestConvDraftId ? pendingMockDrafts.get(latestConvDraftId) : undefined;
      if (
        latestConvDraft &&
        /(写错了|填错了|弄错了|不对|改成|改为|换成|调整为|其实是|应该是)/.test(content)
      ) {
        const amtMatch = /(\d+(?:\.\d+)?)\s*(?:元|块)?/.exec(content);
        const reasonMatch = /(?:事由|原因|备注)\s*(?:写错了|改成|改为|是|为)\s*[，,：:]?\s*(?:是|为)?\s*([^，,。！!]+)/.exec(
          content,
        );
        if (amtMatch?.[1]) {
          const field = latestConvDraft.fields.find((f) => /amount/.test(f.code));
          if (field) field.value = Number(amtMatch[1]);
        }
        if (reasonMatch?.[1]) {
          const field = latestConvDraft.fields.find((f) => f.code === 'reason' || f.code === 'title');
          if (field) field.value = reasonMatch[1].trim();
        }
        latestConvDraft.expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
        latestConvDraft.expired = false;
        latestConvDraft.summary = buildMockDraftSummary(latestConvDraft);
        return ok({
          messageId: `m-${Date.now()}`,
          answer: `已帮你更新草稿内容（${latestConvDraft.summary}），请核对后点击「确认提交」。`,
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: toMockDraftCard(latestConvDraft),
        });
      }
      if (/进度|到哪|批了没|批准了吗|BX-/.test(content)) {
        const latest = submittedMockRecords[0];
        const answer = latest
          ? `你刚提交的「${latest.objectName}」（${latest.serialNo}，${latest.summary}）当前状态：审批中（${latest.node}）。`
          : '「12 月客户拜访差旅报销」（BX-20261208-0012）当前状态：审批中（财务复核）。';
        return ok({
          messageId: `m-${Date.now()}`,
          answer,
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: {
            type: 'task_result',
            action: 'progress',
            serialNo: latest?.serialNo ?? 'BX-20261208-0012',
          },
        });
      }
      if (/^(同意|通过|批准|驳回|拒绝|不同意)(?:[\s，,。！!：:]+(.*))?$/.test(content) && !/[？?]\s*$/.test(content)) {
        const isReject = /^(驳回|拒绝|不同意)/.test(content);
        const verb = isReject ? '驳回' : '同意';
        const draftId = `draft-approve-${Date.now()}`;
        const summary = `操作：${verb} · 单据：12 月客户拜访差旅报销（BX-20261208-0012） · 节点：财务复核`;
        const entry: MockDraftEntry = {
          draftId,
          conversationId: convId,
          objectCode: 'expense_reimbursement',
          objectName: `${verb}：12 月客户拜访差旅报销`,
          summary,
          serialPrefix: 'SP',
          fields: [],
          attachments: [],
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        };
        pendingMockDrafts.set(draftId, entry);
        latestDraftByConversation.set(convId, draftId);
        return ok({
          messageId: `m-${Date.now()}`,
          answer: `已找到待审批单据「12 月客户拜访差旅报销」（BX-20261208-0012），确认要「${verb}」吗？请核对后点击确认，确认后才会生效。`,
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: toMockDraftCard(entry),
        });
      }
      if (/报销|打车|报了|车票/.test(content)) {
        const amountMatch = /(\d+(?:\.\d+)?)\s*(?:元|块)?/.exec(content);
        const amount = Number(amountMatch?.[1] ?? '86');
        const category = /打车|打的|机场|车票|高铁/.test(content) ? '交通费' : '日常费用';
        const draftId = `draft-${Date.now()}`;
        const fields: MockDraftField[] = [
          { code: 'reason', label: '报销事由', type: 'text', value: content.slice(0, 24), required: true },
          { code: 'total_amount', label: '报销金额（元）', type: 'number', value: amount, required: true },
          { code: 'expense_date', label: '发生日期', type: 'date', value: '2026-12-17' },
        ];
        const entry: MockDraftEntry = {
          draftId,
          conversationId: convId,
          objectCode: 'expense_reimbursement',
          objectName: '费用报销单',
          summary: '',
          serialPrefix: 'BX',
          fields,
          attachments: [],
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        };
        entry.summary = buildMockDraftSummary(entry);
        pendingMockDrafts.set(draftId, entry);
        latestDraftByConversation.set(convId, draftId);
        return ok({
          messageId: `m-${Date.now()}`,
          answer: `已生成「费用报销单」草稿：${amount} 元（${category}）。你可以直接在卡片里修改金额、上传发票，或说「金额写错了，是 96」更新后再确认提交。`,
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: toMockDraftCard(entry),
        });
      }
      if (/请假|请[\u4e00-\u9fa5\d半一二两三四五六七八九十个]{1,4}假|休假/.test(content)) {
        const draftId = `draft-${Date.now()}`;
        const dayMatch = /(\d+(?:\.\d+)?)\s*天/.exec(content);
        const days = dayMatch?.[1] ? Number(dayMatch[1]) : 2;
        const fields: MockDraftField[] = [
          { code: 'reason', label: '请假事由', type: 'text', value: content, required: true },
          { code: 'days', label: '请假天数', type: 'number', value: days, required: true },
        ];
        const entry: MockDraftEntry = {
          draftId,
          conversationId: convId,
          objectCode: 'office_leave',
          objectName: '请假申请',
          summary: '',
          serialPrefix: 'QJ',
          fields,
          attachments: [],
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        };
        entry.summary = buildMockDraftSummary(entry);
        pendingMockDrafts.set(draftId, entry);
        latestDraftByConversation.set(convId, draftId);
        return ok({
          messageId: `m-${Date.now()}`,
          answer: '已生成「请假申请」草稿，请核对后点击确认，确认后才会提交审批。',
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
          card: toMockDraftCard(entry),
        });
      }
      if (/流程|字段|权限|总经理|老板|改回/.test(content)) {
        return ok({
          messageId: `m-${Date.now()}`,
          answer: '修改流程、表单或撤回配置请切换到顶部的「配置助手」标签页操作。',
          citations: [],
          usage: null,
          degraded: false,
          guardHits: emptyGuard,
        });
      }
      return ok({
        messageId: `m-${Date.now()}`,
        answer:
          '我还没完全明白你要办的事。你可以直接说「报销昨天打车去机场 86 元」「请假 2 天」「我的报销到哪了」，或切换到顶部「制度问答」查询公司规定。',
        citations: [],
        usage: null,
        degraded: false,
        guardHits: emptyGuard,
      });
    }

    // qa 模式
    if (isGreeting) {
      return ok({
        messageId: `m-${Date.now()}`,
        answer:
          '你好，我是制度问答助手。你可以直接问我公司的报销标准、年假规定或采购审批权限，回答都会附带文档出处。',
        citations: [],
        usage: null,
        degraded: false,
        guardHits: emptyGuard,
      });
    }
    if (/年假|请假|休假/.test(content)) {
      return ok({
        messageId: `m-${Date.now()}`,
        answer: '正式员工满 1 年享带薪年假 5 天，满 10 年 10 天；请假 3 天以上需经总经理审批。',
        citations: [{ title: '考勤与休假管理办法', section: '第 2.1 条' }],
        usage: { promptTokens: 420, completionTokens: 68, latencyMs: 380, model: 'mock-chat' },
        degraded: false,
        guardHits: emptyGuard,
      });
    }
    return ok({
      messageId: `m-${Date.now()}`,
      answer: '差旅报销标准为：一线城市住宿 500 元/晚，高铁二等座据实报销，餐补 100 元/天。',
      citations: [{ title: '差旅报销制度', section: '第 3.2 条' }],
      usage: { promptTokens: 860, completionTokens: 120, latencyMs: 640, model: 'mock-chat' },
      degraded: false,
      guardHits: emptyGuard,
    });
  }),

  http.patch('/api/v1/agent/action-drafts/:id', async ({ params, request }) => {
    await delay(140);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const entry = pendingMockDrafts.get(String(params.id));
    if (!entry) {
      return HttpResponse.json(
        { error: { code: 'NOT_FOUND', message: '办事草稿不存在或已失效' } },
        { status: 404 },
      );
    }
    const body = (await request.json()) as {
      data?: Record<string, unknown>;
      attachments?: MockDraftAttachment[];
    };
    if (body.data) {
      for (const field of entry.fields) {
        if (field.code in body.data) {
          const val = body.data[field.code];
          if (typeof val === 'number' || typeof val === 'string') {
            field.value = val;
          }
        }
      }
    }
    if (body.attachments) {
      entry.attachments = body.attachments;
    }
    entry.expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
    entry.expired = false;
    entry.summary = buildMockDraftSummary(entry);
    return ok({ draftId: entry.draftId, status: 'pending', card: toMockDraftCard(entry) });
  }),

  http.post('/api/v1/agent/action-drafts/:id/recreate', async ({ params }) => {
    await delay(160);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const oldEntry = pendingMockDrafts.get(String(params.id));
    const nextId = `draft-${Date.now()}`;
    const nextEntry: MockDraftEntry = oldEntry
      ? {
          ...oldEntry,
          draftId: nextId,
          expired: false,
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        }
      : {
          draftId: nextId,
          conversationId: 'conv-action',
          objectCode: 'expense_reimbursement',
          objectName: '费用报销单',
          summary: '费用报销单 · 金额 96 元',
          serialPrefix: 'BX',
          fields: [{ code: 'total_amount', label: '报销金额（元）', type: 'number', value: 96, required: true }],
          attachments: [],
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        };
    pendingMockDrafts.set(nextId, nextEntry);
    latestDraftByConversation.set(nextEntry.conversationId, nextId);
    return ok(
      {
        draftId: nextId,
        status: 'pending',
        answer: `已为你重新生成「${nextEntry.objectName}」草稿，原填写内容和附件均已完整保留，15 分钟内有效。`,
        card: toMockDraftCard(nextEntry),
      },
      201,
    );
  }),

  http.post('/api/v1/files/upload', async ({ request }) => {
    await delay(140);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    let filename = '发票附件.pdf';
    let size = 10240;
    try {
      const form = await request.formData();
      const file = form.get('file');
      if (file && typeof file === 'object' && 'name' in file) {
        filename = String((file as File).name || filename);
        size = Number((file as File).size || size);
      }
    } catch {
      // keep fallback filename
    }
    return ok(
      {
        id: `file-${Date.now()}`,
        filename,
        size,
        mimeType: 'application/octet-stream',
      },
      201,
    );
  }),

  http.post('/api/v1/agent/action-drafts/:id/confirm', async ({ params }) => {
    await delay(200);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const draft = pendingMockDrafts.get(String(params.id));
    const serialNo = `${draft?.serialPrefix ?? 'BX'}-2026-${Date.now().toString().slice(-4)}`;
    if (draft && draft.serialPrefix !== 'SP') {
      submittedMockRecords.unshift({
        serialNo,
        objectName: draft.objectName,
        summary: draft.summary,
        node: '部门负责人审批',
      });
    }
    return ok({
      messageId: `m-${Date.now()}`,
      answer: `已确认提交「${draft?.objectName ?? '业务单据'}」，单号 ${serialNo}。`,
      citations: [],
      usage: null,
      degraded: false,
      guardHits: { invalidCitations: [], redactedTitles: [] },
      card: {
        type: 'task_result',
        action: 'create_record',
        objectCode: draft?.objectCode ?? 'expense_reimbursement',
        serialNo,
      },
    });
  }),

  http.get('/api/v1/agent/profile', async () => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      profile: {
        industry: 'manufacturing',
        size: '80 人',
        departments: ['生产部', '品质部', '冲压车间'],
        priorities: ['报销采购', '生产报工'],
      },
      onboarding: {
        status: 'completed',
        step: 3,
        answers: {
          industry: 'manufacturing',
          scale: '80 人',
          departments: ['生产部', '品质部', '冲压车间'],
          priorities: ['报销采购', '生产报工'],
        },
      },
    });
  }),

  http.get('/api/v1/agent/guide/map', async () => {
    await delay(140);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      modules: [
        { code: 'org', name: '组织与人员', total: 2, done: 2, percent: 100 },
        { code: 'flow', name: '流程与审批', total: 3, done: 2, percent: 67 },
        { code: 'kb', name: '知识库', total: 2, done: 1, percent: 50 },
        { code: 'report', name: '报表看板', total: 1, done: 0, percent: 0 },
      ],
      tasks: [
        {
          id: 'g1',
          code: 'org.departments',
          module: '组织与人员',
          title: '补齐部门与车间',
          kind: 'org',
          priority: 1,
          estMinutes: 5,
          dependsOn: [],
          status: 'done',
        },
        {
          id: 'g2',
          code: 'flow.purchase',
          module: '流程与审批',
          title: '配置采购金额分级',
          kind: 'flow',
          priority: 2,
          estMinutes: 10,
          dependsOn: [],
          status: 'pending',
        },
        {
          id: 'g3',
          code: 'kb.expense',
          module: '知识库',
          title: '上传差旅报销制度',
          kind: 'kb',
          priority: 3,
          estMinutes: 3,
          dependsOn: [],
          status: 'pending',
        },
      ],
      next: [
        {
          id: 'g2',
          code: 'flow.purchase',
          module: '流程与审批',
          title: '配置采购金额分级',
          kind: 'flow',
          priority: 2,
          estMinutes: 10,
          dependsOn: [],
          status: 'pending',
        },
        {
          id: 'g3',
          code: 'kb.expense',
          module: '知识库',
          title: '上传差旅报销制度',
          kind: 'kb',
          priority: 3,
          estMinutes: 3,
          dependsOn: [],
          status: 'pending',
        },
      ],
    });
  }),

  http.get('/api/v1/agent/usage', async () => {
    await delay(130);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      calls: 1284,
      failures: 7,
      promptTokens: 386400,
      completionTokens: 92400,
      avgLatencyMs: 860,
      byModel: [
        { model: 'gpt-4o-mini', calls: 1042, promptTokens: 312000, completionTokens: 74200 },
        {
          model: 'text-embedding-3-small',
          calls: 242,
          promptTokens: 74400,
          completionTokens: 18200,
        },
      ],
    });
  }),

  http.get('/api/v1/kb/missed-queries', async () => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      items: [
        {
          id: 'miss-1',
          question: '夜班补贴怎么算？',
          channel: 'wechat_clawbot',
          resolved: false,
          createdAt: '2026-12-08 09:12',
        },
        {
          id: 'miss-2',
          question: '供应商准入需要哪些材料？',
          channel: 'web',
          resolved: false,
          createdAt: '2026-12-07 16:40',
        },
      ],
      total: 2,
    });
  }),

  http.patch('/api/v1/kb/missed-queries/:id', async () => {
    await delay(180);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({ resolved: true });
  }),

  http.get('/api/v1/agent/agents', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(agents);
  }),

  http.get('/api/v1/system/license', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      mode: 'licensed',
      customerName: '示例制造企业',
      maxActiveUsers: 200,
      activeHumanUsers: 45,
      enabledModules: ['factory', 'plugin_inventory', 'ai_config'],
      expiresAt: '2027-12-31T23:59:59.000Z',
      trialEndsAt: null,
      graceEndsAt: '2028-01-14T23:59:59.000Z',
      daysRemaining: 389,
      expiringSoon: false,
      canWrite: true,
      canAddUsers: true,
      machineFingerprint: 'demo-fingerprint-8f3a',
      licenseInstalledAt: '2026-01-01T00:00:00.000Z',
    });
  }),

  http.post('/api/v1/system/license', async () => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      mode: 'licensed',
      customerName: '示例制造企业',
      maxActiveUsers: 200,
      activeHumanUsers: 45,
      enabledModules: ['factory', 'plugin_inventory', 'ai_config'],
      expiresAt: '2027-12-31T23:59:59.000Z',
      trialEndsAt: null,
      graceEndsAt: '2028-01-14T23:59:59.000Z',
      daysRemaining: 389,
      expiringSoon: false,
      canWrite: true,
      canAddUsers: true,
      machineFingerprint: 'demo-fingerprint-8f3a',
      licenseInstalledAt: new Date().toISOString(),
    });
  }),

  http.get('/api/v1/system/metrics', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      onlineUsers: 18,
      queueBacklog: 3,
      queue: {
        'domain-events.waiting': 2,
        'domain-events.active': 1,
        'domain-events.delayed': 1,
        'domain-events.failed': 0,
        'kb.waiting': 0,
        'kb.active': 0,
        'kb.delayed': 0,
        'kb.failed': 0,
      },
      errors24h: 2,
      disk: {
        path: '/data/backups',
        totalBytes: 322122547200,
        freeBytes: 209379655680,
        usedPercent: 35,
      },
      lastBackup: {
        id: 'backup-demo-1',
        filename: 'atlas-backup-20261208-030000-demo.tar.gz',
        status: 'completed',
        createdAt: '2026-12-08T03:00:00.000Z',
      },
      channels: [
        { channelType: 'wechat_clawbot', status: 'active', count: 1 },
        { channelType: 'inapp', status: 'active', count: 1 },
      ],
      license: {
        mode: 'licensed',
        maxActiveUsers: 200,
        activeHumanUsers: 45,
        expiresAt: '2027-12-31T23:59:59.000Z',
        daysRemaining: 389,
      },
      checkedAt: new Date().toISOString(),
    });
  }),

  http.get('/api/v1/system/backups', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      items: [
        {
          id: 'backup-demo-1',
          filename: 'atlas-backup-20261208-030000-demo.tar.gz',
          sizeBytes: 148897792,
          sha256: 'a'.repeat(64),
          status: 'completed',
          errorMessage: null,
          createdAt: '2026-12-08T03:00:00.000Z',
        },
        {
          id: 'backup-demo-2',
          filename: 'atlas-backup-20261207-030000-demo.tar.gz',
          sizeBytes: 146800640,
          sha256: 'b'.repeat(64),
          status: 'completed',
          errorMessage: null,
          createdAt: '2026-12-07T03:00:00.000Z',
        },
      ],
    });
  }),

  http.post('/api/v1/system/backups', async () => {
    await delay(600);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(
      {
        id: 'backup-demo-new',
        filename: 'atlas-backup-20261208-114500-demo.tar.gz',
        sizeBytes: 149946368,
        sha256: 'c'.repeat(64),
        status: 'completed',
        errorMessage: null,
        createdAt: new Date().toISOString(),
      },
      201,
    );
  }),

  http.post('/api/v1/system/backups/:id/restore', async () => {
    await delay(500);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({ restored: true });
  }),

  http.get('/api/v1/system/version', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      appVersion: '0.1.0',
      nodeVersion: 'v22.10.0',
      platform: 'linux',
      arch: 'x64',
      postgresVersion: 'PostgreSQL 16.4',
      upgradeAgentSocket: '/run/atlas-upgrader.sock',
      openclawConfigured: true,
      checkedAt: new Date().toISOString(),
    });
  }),

  http.get('/api/v1/system/settings', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(systemSettings);
  }),

  http.get('/api/v1/mcp/status', async () => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      endpoint: '/api/v1/mcp/stream',
      transport: 'streamable_http',
      stateless: true,
      protocolVersions: ['2025-03-26', '2024-11-05'],
      defaultProtocolVersion: '2025-03-26',
      serverInfo: { name: 'atlas-mcp', version: '1.0.0' },
      tools: [
        {
          name: 'who_am_i',
          title: '当前身份',
          description: '返回 MCP 绑定用户的身份、角色权限概览与配置版本（只读）。',
          write: false,
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
        {
          name: 'record_list',
          title: '业务记录查询',
          description: '按业务对象查询记录列表，自动应用绑定用户的数据范围与字段脱敏（只读）。',
          write: false,
          inputSchema: { type: 'object', properties: { objectCode: { type: 'string' } } },
        },
        {
          name: 'record_create_draft',
          title: '创建业务记录草稿',
          description: '写入边界：仅生成 15 分钟有效的待确认草稿，不直接落库。',
          write: true,
          inputSchema: { type: 'object', properties: { objectCode: { type: 'string' } } },
        },
      ],
    });
  }),

  http.get('/api/v1/mcp/keys', async () => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      items: [
        {
          id: 'mcp-key-demo-1',
          name: '演示客户端密钥',
          keyId: 'mk_live_demo000001',
          userId: demoUser.id,
          userName: demoUser.name,
          username: demoUser.username,
          allowedTools: ['who_am_i', 'record_list'],
          rateLimitRpm: 120,
          status: 'active',
          lastUsedAt: '2026-12-17T08:00:00.000Z',
          expiresAt: null,
          createdAt: '2026-12-16T08:00:00.000Z',
        },
      ],
    });
  }),

  http.post('/api/v1/mcp/keys', async ({ request }) => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as {
      name: string;
      allowedTools?: string[];
      rateLimitRpm?: number;
      expiresAt?: string;
    };
    const keyId = `mk_live_${Math.random().toString(16).slice(2, 14)}`;
    return ok(
      {
        key: {
          id: `mcp-key-${Date.now()}`,
          name: body.name,
          keyId,
          userId: demoUser.id,
          userName: demoUser.name,
          username: demoUser.username,
          allowedTools: body.allowedTools ?? [],
          rateLimitRpm: body.rateLimitRpm ?? 120,
          status: 'active',
          lastUsedAt: null,
          expiresAt: body.expiresAt ?? null,
          createdAt: new Date().toISOString(),
        },
        token: `${keyId}.demo_secret_token_only_shown_once`,
      },
      201,
    );
  }),

  http.post('/api/v1/mcp/keys/:id/revoke', async ({ params }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      key: {
        id: String(params.id),
        name: '演示客户端密钥',
        keyId: 'mk_live_demo000001',
        userId: demoUser.id,
        userName: demoUser.name,
        username: demoUser.username,
        allowedTools: [],
        rateLimitRpm: 120,
        status: 'revoked',
        lastUsedAt: null,
        expiresAt: null,
        createdAt: '2026-12-16T08:00:00.000Z',
      },
    });
  }),

  http.get('/api/v1/mcp/servers', async () => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      items: [
        {
          code: 'demo_erp',
          name: '演示外部 ERP MCP',
          url: 'https://mcp.example.com/stream',
          transport: 'streamable_http',
          authType: 'bearer',
          authHeaderName: null,
          hasAuthToken: true,
          enabled: true,
          timeoutMs: 15000,
          toolPrefix: 'erp',
          toolCount: 2,
          tools: [
            { name: 'stock_lookup', description: '查询外部 ERP 库存' },
            { name: 'order_sync', description: '同步外部订单状态' },
          ],
          lastDiscoveredAt: '2026-12-17T08:00:00.000Z',
          updatedAt: '2026-12-17T08:00:00.000Z',
        },
      ],
    });
  }),

  http.post('/api/v1/mcp/servers/discover', async ({ request }) => {
    await delay(150);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as { code: string };
    return ok({
      code: body.code,
      tools: [
        { name: 'stock_lookup', description: '查询外部 ERP 库存' },
        { name: 'order_sync', description: '同步外部订单状态' },
      ],
    });
  }),

  http.get('/api/v1/channels/h5/:token', async ({ params }) => {
    await delay(150);
    const task = todos.find((item) => item.id === 'task-2') ?? todos[0];
    return ok({
      token: params.token,
      task,
      expiresAt: '2026-12-08 10:30',
      allowedActions: ['approve', 'reject'],
    });
  }),

  http.post('/api/v1/channels/h5/:token/action', async ({ request }) => {
    const body = (await request.json()) as { action: 'approve' | 'reject' };
    return ok({ status: body.action === 'approve' ? 'APPROVED' : 'REJECTED' });
  }),

  http.get('/api/v1/notifications', async () => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const unread = mockNotifications.filter((item) => !item.isRead).length;
    return ok({
      items: mockNotifications,
      total: mockNotifications.length,
      unreadCount: unread,
      page: 1,
      pageSize: 20,
    });
  }),

  http.get('/api/v1/notifications/unread-count', async () => {
    await delay(60);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const unread = mockNotifications.filter((item) => !item.isRead).length;
    const todo = todos.filter((item) => item.status === 'PENDING').length;
    return ok({ unreadCount: unread, unread, todo });
  }),

  http.post('/api/v1/notifications/:id/read', async ({ params }) => {
    await delay(60);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const target = mockNotifications.find((item) => item.id === params.id);
    if (target) {
      target.isRead = true;
      target.readAt = new Date().toISOString();
    }
    return ok({ id: String(params.id), isRead: true, readAt: target?.readAt ?? null });
  }),

  http.post('/api/v1/notifications/read-all', async () => {
    await delay(60);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    let updated = 0;
    const now = new Date().toISOString();
    for (const item of mockNotifications) {
      if (!item.isRead) {
        item.isRead = true;
        item.readAt = now;
        updated += 1;
      }
    }
    return ok({ updated });
  }),

  http.get('/api/v1/notifications/robots', async () => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok([]);
  }),

  http.get('/api/v1/channels/status', async () => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      wechatClawbot: { connected: true, accountName: '企业微信演示助手', boundUsers: 18 },
      h5: { enabled: true },
    });
  }),

  http.get('/api/v1/system/settings/model', async () => {
    await delay(80);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(mockModelSettings);
  }),

  http.put('/api/v1/system/settings/model', async ({ request }) => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const patch = (await request.json()) as Record<string, unknown>;
    mockModelSettings = { ...mockModelSettings, ...patch, updatedAt: new Date().toISOString() };
    return ok({ settings: mockModelSettings, embeddingChanged: false, reembedQueued: false });
  }),

  http.post('/api/v1/system/settings/model/test', async () => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({ ok: true, latencyMs: 180, model: mockModelSettings.chatModel, message: '模型连通性测试通过（演示模式）' });
  }),

  http.get('/api/v1/agent/floating-ball', async () => {
    await delay(60);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(mockFloatingBall);
  }),

  http.put('/api/v1/agent/floating-ball', async ({ request }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const patch = (await request.json()) as Partial<typeof mockFloatingBall>;
    mockFloatingBall = { ...mockFloatingBall, ...patch };
    return ok(mockFloatingBall);
  }),

  ...collabHandlers,
];
