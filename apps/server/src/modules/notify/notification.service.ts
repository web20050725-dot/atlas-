import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { AuthContext } from '../auth/auth.types';
import { NotificationRepository, type NotificationRow } from './notification.repository';
import { nextDndDeliveryAt, shouldDelayForDnd, startOfLocalDay } from './notification.dnd';
import { RealtimeService } from './realtime.service';
import { RobotService } from './robot.service';
import {
  DEFAULT_NOTIFICATION_PREFERENCE,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNEL_ADAPTERS,
  NOTIFICATION_CHANNEL_TYPES,
  type NotificationCategory,
  type NotificationChannelAdapter,
  type NotificationChannelType,
  type NotificationListQuery,
  type NotificationListResult,
  type NotificationMessage,
  type NotificationPreference,
  type NotificationPreferenceView,
  type NotificationTarget,
  type PublishNotificationInput,
  type PublishNotificationResult,
} from './notification.types';

function normalizePreference(
  preference: Partial<NotificationPreference> | null,
): NotificationPreference {
  if (!preference) {
    return {
      ...DEFAULT_NOTIFICATION_PREFERENCE,
      channelPriority: [...DEFAULT_NOTIFICATION_PREFERENCE.channelPriority],
    };
  }
  return {
    channelPriority: sanitizeChannelPriority(
      preference.channelPriority ?? DEFAULT_NOTIFICATION_PREFERENCE.channelPriority,
    ),
    dndEnabled: preference.dndEnabled ?? DEFAULT_NOTIFICATION_PREFERENCE.dndEnabled,
    dndStart: preference.dndStart ?? DEFAULT_NOTIFICATION_PREFERENCE.dndStart,
    dndEnd: preference.dndEnd ?? DEFAULT_NOTIFICATION_PREFERENCE.dndEnd,
    guidePush: preference.guidePush ?? DEFAULT_NOTIFICATION_PREFERENCE.guidePush,
  };
}

function sanitizeChannelPriority(channels: readonly string[]): NotificationChannelType[] {
  const seen = new Set<string>();
  const result: NotificationChannelType[] = [];
  for (const channel of channels) {
    if (!NOTIFICATION_CHANNEL_TYPES.includes(channel as NotificationChannelType)) continue;
    if (seen.has(channel)) continue;
    seen.add(channel);
    result.push(channel as NotificationChannelType);
  }
  return result;
}

function isCategory(value: string): value is NotificationCategory {
  return NOTIFICATION_CATEGORIES.includes(value as NotificationCategory);
}

function asTarget(value: unknown): NotificationTarget | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const target = value as Record<string, unknown>;
  if (typeof target.targetType !== 'string' || typeof target.id !== 'string') return undefined;
  if (
    !['task', 'record', 'changeset', 'guide', 'automation'].includes(target.targetType) ||
    !target.id
  ) {
    return undefined;
  }
  return { targetType: target.targetType as NotificationTarget['targetType'], id: target.id };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);
  private readonly adapters = new Map<string, NotificationChannelAdapter>();

  constructor(
    @Inject(NotificationRepository) private readonly repository: NotificationRepository,
    @Inject(NOTIFICATION_CHANNEL_ADAPTERS)
    adapters: NotificationChannelAdapter[],
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(RobotService) private readonly robots: RobotService,
  ) {
    for (const adapter of adapters ?? []) {
      this.adapters.set(adapter.channelType, adapter);
    }
  }

  async list(auth: AuthContext, query: NotificationListQuery): Promise<NotificationListResult> {
    const result = await this.repository.listNotifications(auth.tenant.id, auth.user.id, query);
    return {
      items: result.items,
      total: result.total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async unreadCount(auth: AuthContext): Promise<{ unread: number; todo: number }> {
    return this.repository.unreadSummary(auth.tenant.id, auth.user.id);
  }

  async markRead(auth: AuthContext, id: string): Promise<NotificationRow> {
    const row = await this.repository.markRead(auth.tenant.id, auth.user.id, id);
    if (!row) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '通知不存在', 404);
    }
    await this.emitUnreadUpdated(auth.tenant.id, auth.user.id);
    return row;
  }

  async readAll(auth: AuthContext): Promise<{ updated: number }> {
    const updated = await this.repository.markAllRead(auth.tenant.id, auth.user.id);
    await this.emitUnreadUpdated(auth.tenant.id, auth.user.id);
    return { updated };
  }

  async getPreferences(auth: AuthContext): Promise<NotificationPreferenceView> {
    const row = await this.repository.getPreference(auth.tenant.id, auth.user.id);
    return {
      ...normalizePreference(
        row
          ? {
              channelPriority: row.channelPriority as NotificationChannelType[],
              dndEnabled: row.dndEnabled,
              dndStart: row.dndStart,
              dndEnd: row.dndEnd,
              guidePush: row.guidePush,
            }
          : null,
      ),
      userId: auth.user.id,
    };
  }

  async updatePreferences(
    auth: AuthContext,
    patch: Partial<NotificationPreference>,
  ): Promise<NotificationPreferenceView> {
    const current = await this.getPreferences(auth);
    const next = normalizePreference({
      channelPriority: patch.channelPriority ?? current.channelPriority,
      dndEnabled: patch.dndEnabled ?? current.dndEnabled,
      dndStart: patch.dndStart ?? current.dndStart,
      dndEnd: patch.dndEnd ?? current.dndEnd,
      guidePush: patch.guidePush ?? current.guidePush,
    });
    if (next.channelPriority.length === 0) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '至少保留一个通知通道', 400);
    }
    const row = await this.repository.upsertPreference(auth.tenant.id, auth.user.id, next);
    return {
      ...normalizePreference({
        channelPriority: row.channelPriority as NotificationChannelType[],
        dndEnabled: row.dndEnabled,
        dndStart: row.dndStart,
        dndEnd: row.dndEnd,
        guidePush: row.guidePush,
      }),
      userId: row.userId,
    };
  }

  /**
   * 生成站内通知并按偏好路由外部通道。站内通知始终落库；外部通道失败/未就绪
   * 只影响 notification_deliveries，不影响通知中心可见性。
   */
  async publish(input: PublishNotificationInput): Promise<PublishNotificationResult> {
    if (!isCategory(input.category)) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '通知分类不合法', 400);
    }
    const now = input.now ?? new Date();
    const timezone = await this.repository.getTenantTimezone(input.tenantId);
    const uniqueUserIds = [...new Set(input.userIds)].filter(Boolean);
    let recipients = uniqueUserIds;
    if (input.category === 'system' || input.category === 'guide') {
      recipients = await this.repository.listConfigAdminIds(input.tenantId, uniqueUserIds);
    }

    const notificationIds: string[] = [];
    let skippedByDailyGuideLimit = 0;
    let firstMessage: NotificationMessage | null = null;
    for (const userId of recipients) {
      const preference = await this.resolvePreference(input.tenantId, userId);
      if (input.category === 'guide') {
        const dayStart = startOfLocalDay(now, timezone);
        const existing = await this.repository.countGuideNotificationsSince(
          input.tenantId,
          userId,
          dayStart,
        );
        if (existing > 0) {
          skippedByDailyGuideLimit += 1;
          continue;
        }
      }

      const target = input.target;
      const urgent = input.urgent === true;
      const body = input.body ?? '';
      const cardJson: Record<string, unknown> = {
        title: input.title,
        body,
        category: input.category,
        ...(target ? { target } : {}),
        urgent,
        createdAt: now.toISOString(),
      };
      const notification = await this.repository.createNotification({
        tenantId: input.tenantId,
        userId,
        category: input.category,
        title: input.title,
        cardJson,
      });
      notificationIds.push(notification.id);
      const message: NotificationMessage = {
        notificationId: notification.id,
        tenantId: input.tenantId,
        userId,
        category: input.category,
        title: input.title,
        body,
        card: cardJson,
        ...(target ? { target } : {}),
        urgent,
      };
      if (!firstMessage) firstMessage = message;
      try {
        await this.emitNotificationCreated(notification, input.tenantId, userId);
      } catch (error) {
        this.logger.warn(
          `通知 ${notification.id} 实时推送失败（站内通知已保留）：${errorText(error)}`,
        );
      }
      try {
        await this.routeNotification(message, preference, timezone, now);
      } catch (error) {
        this.logger.error(
          `通知 ${notification.id} 外部通道路由失败，站内通知已保留：${errorText(error)}`,
        );
      }
    }

    if (firstMessage) {
      try {
        await this.robots.dispatch({
          tenantId: input.tenantId,
          notificationId: firstMessage.notificationId,
          category: input.category,
          title: input.title,
          body: input.body ?? '',
          card: firstMessage.card,
          urgent: input.urgent === true,
          ...(input.target ? { target: input.target } : {}),
          now,
        });
      } catch (error) {
        this.logger.warn(`群机器人通知投递调度失败：${errorText(error)}`);
      }
    }

    return {
      notificationIds,
      recipients: recipients.length,
      skippedByDailyGuideLimit,
    };
  }

  private async emitNotificationCreated(
    notification: NotificationRow,
    tenantId: string,
    userId: string,
  ): Promise<void> {
    const summary = await this.repository.unreadSummary(tenantId, userId);
    await this.realtime.publishToUser(tenantId, userId, 'notification.created', {
      notification: {
        id: notification.id,
        category: notification.category,
        title: notification.title,
        card: notification.cardJson,
        isRead: notification.isRead,
        readAt: notification.readAt,
        createdAt: notification.createdAt,
      },
      unread: summary.unread,
      todo: summary.todo,
    });
    await this.realtime.publishToUser(tenantId, userId, 'unread.updated', summary);
  }

  private async emitUnreadUpdated(tenantId: string, userId: string): Promise<void> {
    try {
      const summary = await this.repository.unreadSummary(tenantId, userId);
      await this.realtime.publishToUser(tenantId, userId, 'unread.updated', summary);
    } catch (error) {
      this.logger.warn(`未读汇总实时推送失败：${errorText(error)}`);
    }
  }

  /**
   * 由 worker 周期调用：处理免打扰延迟到期的投递；主通道失败时按优先级降级。
   */
  async deliverDue(now = new Date(), limit = 100): Promise<number> {
    const pending = await this.repository.listPendingDeliveries(now, limit);
    let processed = 0;
    for (const row of pending) {
      const preference = normalizePreference(row.preference);
      const priority = preference.channelPriority;
      const category = isCategory(row.category) ? row.category : 'system';
      const card = row.cardJson;
      const target = asTarget(card.target);
      const message: NotificationMessage = {
        notificationId: row.notificationId,
        tenantId: row.tenantId,
        userId: row.userId,
        category,
        title: row.title,
        body: typeof card.body === 'string' ? card.body : '',
        card,
        ...(target ? { target } : {}),
        urgent: card.urgent === true,
      };
      if (category === 'guide' && !preference.guidePush) {
        await this.repository.updateDelivery(row.deliveryId, {
          status: 'skipped',
          errorMessage: 'GUIDE_PUSH_DISABLED',
          attemptCount: row.attemptCount + 1,
          nextAttemptAt: null,
        });
        processed += 1;
        continue;
      }

      const boundChannels = new Set(
        await this.repository.listActiveChannelTypes(row.tenantId, row.userId),
      );
      const startIndex = Math.max(0, priority.indexOf(row.channelType as NotificationChannelType));
      const attemptCount = row.attemptCount + 1;

      if (!boundChannels.has(row.channelType)) {
        await this.repository.updateDelivery(row.deliveryId, {
          status: 'skipped',
          errorMessage: 'CHANNEL_UNBOUND',
          attemptCount,
          nextAttemptAt: null,
        });
      } else {
        const adapter = this.adapters.get(row.channelType);
        if (!adapter || !adapter.enabled) {
          await this.repository.updateDelivery(row.deliveryId, {
            status: 'skipped',
            errorMessage: 'CHANNEL_NOT_READY',
            attemptCount,
            nextAttemptAt: null,
          });
        } else {
          try {
            await adapter.send(message);
            await this.repository.updateDelivery(row.deliveryId, {
              status: 'sent',
              errorMessage: null,
              attemptCount,
              nextAttemptAt: null,
              sentAt: now,
            });
            processed += 1;
            continue;
          } catch (error) {
            await this.repository.updateDelivery(row.deliveryId, {
              status: 'failed',
              errorMessage: errorText(error).slice(0, 1000),
              attemptCount,
              nextAttemptAt: null,
            });
          }
        }
      }

      await this.attemptChannels(message, preference, boundChannels, now, startIndex + 1);
      processed += 1;
    }
    processed += await this.robots.deliverDue(now, limit);
    return processed;
  }

  private async resolvePreference(
    tenantId: string,
    userId: string,
  ): Promise<NotificationPreference> {
    const row = await this.repository.getPreference(tenantId, userId);
    return normalizePreference(
      row
        ? {
            channelPriority: row.channelPriority as NotificationChannelType[],
            dndEnabled: row.dndEnabled,
            dndStart: row.dndStart,
            dndEnd: row.dndEnd,
            guidePush: row.guidePush,
          }
        : null,
    );
  }

  private async routeNotification(
    message: NotificationMessage,
    preference: NotificationPreference,
    timezone: string,
    now: Date,
  ): Promise<void> {
    if (message.category === 'guide' && !preference.guidePush) return;

    const boundChannels = new Set(
      await this.repository.listActiveChannelTypes(message.tenantId, message.userId),
    );
    const available = preference.channelPriority.filter((channel) => boundChannels.has(channel));
    if (available.length === 0) return;

    if (shouldDelayForDnd(message.category, message.urgent, now, preference, timezone)) {
      const primaryChannel = available[0];
      if (!primaryChannel) return;
      await this.repository.insertDelivery({
        notificationId: message.notificationId,
        channelType: primaryChannel,
        status: 'pending',
        nextAttemptAt: nextDndDeliveryAt(now, preference, timezone),
        attemptCount: 0,
      });
      return;
    }

    await this.attemptChannels(message, preference, boundChannels, now, 0);
  }

  private async attemptChannels(
    message: NotificationMessage,
    preference: NotificationPreference,
    boundChannels: Set<string>,
    now: Date,
    startIndex: number,
  ): Promise<boolean> {
    for (let index = startIndex; index < preference.channelPriority.length; index += 1) {
      const channel = preference.channelPriority[index];
      if (!channel || !boundChannels.has(channel)) continue;
      const adapter = this.adapters.get(channel);
      if (!adapter || !adapter.enabled) {
        await this.repository.insertDelivery({
          notificationId: message.notificationId,
          channelType: channel,
          status: 'skipped',
          errorMessage: 'CHANNEL_NOT_READY',
          attemptCount: 0,
        });
        continue;
      }
      try {
        await adapter.send(message);
        await this.repository.insertDelivery({
          notificationId: message.notificationId,
          channelType: channel,
          status: 'sent',
          attemptCount: 1,
          sentAt: now,
        });
        return true;
      } catch (error) {
        this.logger.warn(
          `通知 ${message.notificationId} 通过 ${channel} 发送失败：${errorText(error)}`,
        );
        await this.repository.insertDelivery({
          notificationId: message.notificationId,
          channelType: channel,
          status: 'failed',
          errorMessage: errorText(error).slice(0, 1000),
          attemptCount: 1,
        });
      }
    }
    return false;
  }
}
