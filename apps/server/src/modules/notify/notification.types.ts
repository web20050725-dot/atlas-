export const NOTIFICATION_CATEGORIES = ['todo', 'flow', 'record', 'guide', 'system'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** 通知通道类型；`in_app` 站内通知由 notifications 表本身承载，不进入外部通道优先级。 */
export const NOTIFICATION_CHANNEL_TYPES = [
  'wechat_clawbot',
  'wecom',
  'dingtalk',
  'feishu',
  'mp_weixin',
  'sms',
] as const;
export type NotificationChannelType = (typeof NOTIFICATION_CHANNEL_TYPES)[number];

export const DEFAULT_CHANNEL_PRIORITY: NotificationChannelType[] = [
  'wechat_clawbot',
  'wecom',
  'dingtalk',
  'feishu',
  'mp_weixin',
];

export const NOTIFICATION_CHANNEL_ADAPTERS = Symbol('NOTIFICATION_CHANNEL_ADAPTERS');

export interface NotificationTarget {
  targetType: 'task' | 'record' | 'changeset' | 'guide' | 'automation';
  id: string;
}

export interface NotificationMessage {
  notificationId: string;
  tenantId: string;
  userId: string;
  category: NotificationCategory;
  title: string;
  body: string;
  card: Record<string, unknown>;
  target?: NotificationTarget;
  urgent: boolean;
}

/**
 * 外部通道适配器。WP-12 只提供路由与投递状态；OpenClaw 等具体适配器由 WP-15 实现。
 * 未注册适配器的通道会记录为 skipped，不影响站内通知。
 */
export interface NotificationChannelAdapter {
  readonly channelType: NotificationChannelType;
  readonly enabled: boolean;
  send(message: NotificationMessage): Promise<void>;
}

export interface NotificationPreference {
  channelPriority: NotificationChannelType[];
  dndEnabled: boolean;
  dndStart: string;
  dndEnd: string;
  guidePush: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCE: NotificationPreference = {
  channelPriority: DEFAULT_CHANNEL_PRIORITY,
  dndEnabled: true,
  dndStart: '22:00',
  dndEnd: '07:30',
  guidePush: true,
};

export interface PublishNotificationInput {
  tenantId: string;
  userIds: string[];
  category: NotificationCategory;
  title: string;
  body?: string;
  target?: NotificationTarget;
  urgent?: boolean;
  /** 仅测试和内部批处理使用；正常请求使用当前时间。 */
  now?: Date;
}

export interface PublishNotificationResult {
  notificationIds: string[];
  recipients: number;
  skippedByDailyGuideLimit: number;
}

export interface NotificationListItem {
  id: string;
  category: NotificationCategory;
  title: string;
  card: Record<string, unknown>;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
}

export interface NotificationListQuery {
  unreadOnly: boolean;
  category?: NotificationCategory;
  page: number;
  pageSize: number;
}

export interface NotificationListResult {
  items: NotificationListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface NotificationPreferenceView extends NotificationPreference {
  userId: string;
}

export interface DeliveryView {
  id: string;
  notificationId: string;
  channelType: string;
  status: 'pending' | 'sent' | 'failed' | 'skipped';
  errorMessage: string | null;
  nextAttemptAt: Date | null;
  attemptCount: number;
  sentAt: Date | null;
}
