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
}

export const workspaceApi = {
  dashboard(): Promise<DashboardSummary> {
    return http.get<DashboardSummary>('/dashboard/summary');
  },
  tasks(params: TaskQuery = {}): Promise<TaskPage> {
    return http.get<TaskPage>('/flow/tasks', { params });
  },
  task(id: string): Promise<TodoTask> {
    return http.get<TodoTask>(`/flow/tasks/${id}`);
  },
  act(id: string, input: TaskActionInput): Promise<TodoTask> {
    return http.post<TodoTask>(`/flow/tasks/${id}/action`, input);
  },
  bindChannel(): Promise<{ bound: boolean; channel: string; boundAt: string }> {
    return http.post<{ bound: boolean; channel: string; boundAt: string }>('/channels/bind');
  },
};
