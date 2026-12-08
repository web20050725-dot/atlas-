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

let loggedIn = false;
let initialized = false;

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
    loggedIn = true;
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
    loggedIn = false;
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
    loggedIn = true;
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

  http.get('/api/v1/agent/agents', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(agents);
  }),

  http.get('/api/v1/system/settings', async () => {
    await delay(100);
    if (!loggedIn) return HttpResponse.json(unauthorized, { status: 401 });
    return ok(systemSettings);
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
