import type { FormSchema } from '@atlas/form-core';
import { asList, http } from '@/lib/http';
import type { DashboardSummary, TodoTask } from '@/types/domain';

export interface TaskQuery {
  page?: number;
  pageSize?: number;
  status?: string;
  keyword?: string;
}

export interface TaskPage {
  items: TodoTask[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TaskActionInput {
  action: 'approve' | 'reject';
  comment: string;
  formPatch?: Record<string, unknown>;
}

export interface WorkspaceObjectSummary {
  code: string;
  name: string;
  groupName: string;
  description?: string;
  canCreate: boolean;
  canRead: boolean;
}

export interface WorkspaceObjectDetail {
  code: string;
  name: string;
  groupName: string;
  schema: FormSchema;
  permissions: {
    read: boolean;
    create: boolean;
    update: boolean;
  };
}

export interface WorkspaceRecordView {
  id: string;
  objectCode: string;
  serialNo: string | null;
  title: string | null;
  status: string;
  flowStatus: string;
  flowSummary: {
    instanceId?: string;
    status?: string;
    currentNodeName?: string;
    assigneeNames?: string[];
  } | null;
  data: Record<string, unknown>;
  subtables?: Record<string, Array<Record<string, unknown>>>;
  createdAt: string;
  updatedAt?: string;
}

export interface WorkspaceRecordPage {
  items: WorkspaceRecordView[];
  total: number;
  page: number;
  pageSize: number;
}

interface RawMetaObjectRow {
  code?: unknown;
  name?: unknown;
  groupName?: unknown;
  group?: unknown;
  description?: unknown;
  status?: unknown;
  archived?: unknown;
  permissions?: { read?: boolean; create?: boolean; update?: boolean };
}

export const workspaceApi = {
  dashboard(): Promise<DashboardSummary> {
    return http.get<DashboardSummary>('/dashboard/summary');
  },
  tasks(params: TaskQuery = {}): Promise<TaskPage> {
    const { status, keyword, ...rest } = params;
    const tab = status === 'APPROVED' || status === 'REJECTED' ? 'done' : 'pending';
    return http.get<TaskPage>('/flow/tasks', {
      params: { ...rest, tab, q: keyword || undefined },
    });
  },
  task(id: string): Promise<TodoTask> {
    return http.get<TodoTask>(`/flow/tasks/${id}`);
  },
  act(id: string, input: TaskActionInput): Promise<TodoTask> {
    if (input.action === 'approve') {
      return http.post<TodoTask>(`/flow/tasks/${id}/approve`, {
        comment: input.comment,
        formPatch: input.formPatch,
      });
    }
    return http.post<TodoTask>(`/flow/tasks/${id}/reject`, {
      comment: input.comment,
      returnTarget: 'starter',
    });
  },
  bindChannel(): Promise<{ bound: boolean; channel: string; boundAt: string }> {
    return http.post<{ bound: boolean; channel: string; boundAt: string }>('/channels/bind');
  },
  async availableObjects(): Promise<WorkspaceObjectSummary[]> {
    const res = await http.get<{ items: RawMetaObjectRow[] } | RawMetaObjectRow[]>('/meta/objects');
    return asList(res)
      .filter((row) => row.status !== 'archived' && row.archived !== true)
      .map((row) => ({
        code: String(row.code ?? ''),
        name: String(row.name ?? row.code ?? ''),
        groupName: String(row.groupName ?? row.group ?? '常用单据'),
        description: typeof row.description === 'string' ? row.description : undefined,
        canCreate: row.permissions?.create !== false,
        canRead: row.permissions?.read !== false,
      }))
      .filter((row) => row.code.length > 0);
  },
  async objectSchema(code: string): Promise<WorkspaceObjectDetail> {
    const res = await http.get<{
      code?: string;
      name?: string;
      groupName?: string;
      schema?: FormSchema;
      schemaJson?: FormSchema;
      permissions?: { read?: boolean; create?: boolean; update?: boolean };
    }>(`/meta/objects/${encodeURIComponent(code)}`);
    const schema = res.schema ?? res.schemaJson ?? { fields: [] };
    return {
      code: res.code ?? code,
      name: res.name ?? code,
      groupName: res.groupName ?? '常用单据',
      schema,
      permissions: {
        read: res.permissions?.read !== false,
        create: res.permissions?.create !== false,
        update: res.permissions?.update !== false,
      },
    };
  },
  submitRecord(
    objectCode: string,
    input: {
      data: Record<string, unknown>;
      subtables?: Record<string, Array<Record<string, unknown>>>;
      submit: boolean;
    },
  ): Promise<WorkspaceRecordView> {
    return http.post<WorkspaceRecordView>(`/records/${encodeURIComponent(objectCode)}`, input);
  },
  listRecords(
    objectCode: string,
    params: { q?: string; page?: number; pageSize?: number } = {},
  ): Promise<WorkspaceRecordPage> {
    return http.post<WorkspaceRecordPage>(`/records/${encodeURIComponent(objectCode)}/query`, {
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
      ...(params.q?.trim() ? { q: params.q.trim() } : {}),
    });
  },
  getRecord(objectCode: string, id: string): Promise<WorkspaceRecordView> {
    return http.get<WorkspaceRecordView>(
      `/records/${encodeURIComponent(objectCode)}/${encodeURIComponent(id)}`,
    );
  },
  withdrawFlow(instanceId: string): Promise<{ status: string }> {
    return http.post<{ status: string }>(
      `/flow/instances/${encodeURIComponent(instanceId)}/withdraw`,
      {},
    );
  },
};
