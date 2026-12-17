import { delay, http, HttpResponse } from 'msw';
import type { LoginRequest } from '@atlas/shared-types';
import type { FormSchema } from '@atlas/form-core';
import type { FlowDefinition } from '@atlas/flow-core';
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
    return ok(orgUnits);
  }),

  http.get('/api/v1/org/users', async ({ request }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const url = new URL(request.url);
    const keyword = (url.searchParams.get('keyword') ?? '').toLowerCase();
    const status = url.searchParams.get('status') ?? '';
    const filtered = people.filter(
      (person) =>
        (!status || person.status === status) &&
        (!keyword ||
          person.name.toLowerCase().includes(keyword) ||
          person.employeeNo.toLowerCase().includes(keyword) ||
          person.orgUnitName.toLowerCase().includes(keyword)),
    );
    return ok(filtered);
  }),

  http.get('/api/v1/iam/roles', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(roles);
  }),

  http.get('/api/v1/meta/objects', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(metaObjects);
  }),

  http.get('/api/v1/meta/forms', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(forms);
  }),

  http.get('/api/v1/meta/forms/:code', async ({ params }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const definition = forms.find((item) => item.code === params.code) ?? forms[0];
    return ok({ definition, schema: schemaFor(String(params.code)) });
  }),

  http.get('/api/v1/flow/definitions', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(flows);
  }),

  http.get('/api/v1/flow/definitions/:code/draft', async ({ params }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(
      params.code === 'expense_approval' ? reimbursementFlowDraft : flowFor(String(params.code)),
    );
  }),

  http.get('/api/v1/flow/definitions/:code', async ({ params }) => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(flowFor(String(params.code)));
  }),

  http.get('/api/v1/automation/rules', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(automations);
  }),

  http.get('/api/v1/templates', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(templates);
  }),

  http.get('/api/v1/config/changesets', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(changesets);
  }),

  http.post('/api/v1/config/changesets', async ({ request }) => {
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as {
      title?: string;
      operations?: unknown[];
      autoApply?: boolean;
    };
    if (!body.title || !Array.isArray(body.operations) || body.operations.length === 0) {
      return HttpResponse.json(
        { error: { code: 'VALIDATION_FAILED', message: '变更集标题与操作不能为空' } },
        { status: 400 },
      );
    }
    const created = {
      id: `c-${Date.now()}`,
      title: body.title,
      source: 'ui' as const,
      status: body.autoApply ? ('APPROVED' as const) : ('DRAFT' as const),
      operatorName: demoUser.name,
      operations: body.operations.length,
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
      summary: body.autoApply ? '已自动发布' : '草稿待发布',
    };
    changesets.unshift(created);
    return ok({
      id: created.id,
      status: created.status,
      configVersion: demoUser.configVersion + 1,
    });
  }),

  http.post('/api/v1/config/changesets/:id/apply', async ({ params }) => {
    await delay(260);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      changeset: { id: params.id, status: 'applied' },
      targetVersion: 8,
      source: 'ui',
      title: '采购流程调整',
    });
  }),

  http.post('/api/v1/agent/conversations', async ({ request }) => {
    await delay(160);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as { mode?: string; channel?: string };
    return ok({
      id: `conv-${Date.now()}`,
      mode: body.mode ?? 'qa',
      channel: body.channel ?? 'web',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }),

  http.get('/api/v1/agent/conversations/:id/messages', async () => {
    await delay(120);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({ items: [] });
  }),

  http.post('/api/v1/agent/conversations/:id/chat', async ({ request }) => {
    await delay(420);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    const body = (await request.json()) as { content?: string };
    const content = body.content ?? '';
    if (content.includes('确认发布')) {
      return ok({
        messageId: `m-${Date.now()}`,
        answer: '已发布变更集，配置版本推进到 v8；新配置已生效。',
        citations: [],
        usage: null,
        degraded: false,
        guardHits: { invalidCitations: [], redactedTitles: [] },
        card: { type: 'config_published', changesetId: 'c-1007', targetVersion: 8 },
      });
    }
    if (content.includes('报销')) {
      return ok({
        messageId: `m-${Date.now()}`,
        answer: '已生成报销草稿：差旅费 800 元，费用类型为交通费。确认后写入业务记录。',
        citations: [],
        usage: null,
        degraded: false,
        guardHits: { invalidCitations: [], redactedTitles: [] },
        card: {
          type: 'action_draft',
          draftId: `draft-${Date.now()}`,
          objectName: '费用报销单',
          summary: '差旅费 · 800 元 · 交通费',
          missingFields: ['发票附件'],
        },
      });
    }
    if (
      content.includes('改') ||
      content.includes('字段') ||
      content.includes('流程') ||
      content.includes('总经理')
    ) {
      return ok({
        messageId: `m-${Date.now()}`,
        answer: '已生成变更集「采购 5000 元以下不经过总经理」，未发布。请先核对影响再确认发布。',
        citations: [],
        usage: null,
        degraded: false,
        guardHits: { invalidCitations: [], redactedTitles: [] },
        card: {
          type: 'config_changeset',
          changesetId: 'c-1007',
          title: '采购 5000 元以下不经过总经理',
          source: 'agent',
          impact: { affectedRecords: 12, runningFlows: 3, affectedUsers: 5, warnings: [] },
        },
      });
    }
    return ok({
      messageId: `m-${Date.now()}`,
      answer: '差旅报销标准为：一线城市住宿 500 元/晚，高铁二等座据实报销，餐补 100 元/天。',
      citations: [{ title: '差旅报销制度', section: '第 3.2 条' }],
      usage: { promptTokens: 860, completionTokens: 120, latencyMs: 640, model: 'mock-chat' },
      degraded: false,
      guardHits: { invalidCitations: [], redactedTitles: [] },
    });
  }),

  http.post('/api/v1/agent/action-drafts/:id/confirm', async ({ params }) => {
    await delay(260);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok({
      messageId: `m-${Date.now()}`,
      answer: `草稿 ${params.id} 已确认，报销单已创建，单号 BX-2026-0008。`,
      citations: [],
      usage: null,
      degraded: false,
      guardHits: { invalidCitations: [], redactedTitles: [] },
      card: {
        type: 'task_result',
        action: 'create_record',
        objectCode: 'expense_reimbursement',
        serialNo: 'BX-2026-0008',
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
];
