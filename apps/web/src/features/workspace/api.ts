import { http } from '@/lib/http';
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
};
