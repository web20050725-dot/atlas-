import type { Status } from '@/types/domain';

export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral' | 'info';

export interface StatusMeta {
  label: string;
  tone: StatusTone;
}

export const STATUS_META: Record<Status, StatusMeta> = {
  ACTIVE: { label: '启用', tone: 'success' },
  INACTIVE: { label: '停用', tone: 'neutral' },
  DRAFT: { label: '草稿', tone: 'neutral' },
  PENDING: { label: '待处理', tone: 'warning' },
  APPROVED: { label: '已通过', tone: 'success' },
  REJECTED: { label: '已驳回', tone: 'danger' },
  VOIDED: { label: '已作废', tone: 'danger' },
  SENT: { label: '已发送', tone: 'info' },
  FAILED: { label: '发送失败', tone: 'danger' },
  REVOKED: { label: '已吊销', tone: 'neutral' },
  EXPIRED: { label: '已过期', tone: 'warning' },
};

export function getStatusMeta(status: string): StatusMeta {
  return STATUS_META[status as Status] ?? { label: status, tone: 'neutral' };
}
