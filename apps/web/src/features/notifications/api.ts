import { http } from '@/lib/http';

export type NotificationCategory = 'todo' | 'flow' | 'record' | 'guide' | 'system';

export interface NotificationItem {
  id: string;
  category: NotificationCategory;
  title: string;
  card: Record<string, unknown>;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationListResult {
  items: NotificationItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface UnreadSummary {
  unread: number;
  todo: number;
}

export interface RobotView {
  code: string;
  name: string;
  channelType: 'wecom' | 'dingtalk' | 'webhook';
  categories: NotificationCategory[];
  enabled: boolean;
  description: string | null;
  hasWebhookUrl: boolean;
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RobotDeliveryAttempt {
  attempt: number;
  at: string;
  status: 'sent' | 'failed';
  httpStatus?: number;
  error?: string;
}

export interface RobotDeliveryView {
  id: string;
  robotCode: string;
  robotName: string;
  notificationId: string | null;
  category: string;
  title: string;
  status: 'pending' | 'sent' | 'failed' | 'skipped';
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  sentAt: string | null;
  errorMessage: string | null;
  attempts: RobotDeliveryAttempt[];
  createdAt: string;
}

export const notificationsApi = {
  list(params: { unreadOnly?: boolean; page?: number; pageSize?: number } = {}) {
    const search = new URLSearchParams();
    if (params.unreadOnly) search.set('unreadOnly', 'true');
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const suffix = search.toString();
    return http.get<NotificationListResult>(`/notifications${suffix ? `?${suffix}` : ''}`);
  },
  unreadCount() {
    return http.get<UnreadSummary>('/notifications/unread-count');
  },
  markRead(id: string) {
    return http.post<{ id: string; isRead: boolean; readAt: string | null }>(
      `/notifications/${id}/read`,
    );
  },
  readAll() {
    return http.post<{ updated: number }>('/notifications/read-all');
  },
  robots() {
    return http.get<RobotView[]>('/notifications/robots');
  },
  robotDeliveries(params: { robotCode?: string; limit?: number } = {}) {
    const search = new URLSearchParams();
    if (params.robotCode) search.set('robotCode', params.robotCode);
    if (params.limit) search.set('limit', String(params.limit));
    const suffix = search.toString();
    return http.get<RobotDeliveryView[]>(
      `/notifications/robots/deliveries${suffix ? `?${suffix}` : ''}`,
    );
  },
};