import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { userIdentities, users } from '../../common/db/schema/auth';
import {
  notificationDeliveries,
  notificationPreferences,
  notifications,
} from '../../common/db/schema/automation';
import { roleAssignments, roles } from '../../common/db/schema/iam';
import { tenants } from '../../common/db/schema/system';
import type {
  NotificationCategory,
  NotificationListItem,
  NotificationListQuery,
  NotificationPreference,
} from './notification.types';

export type NotificationRow = typeof notifications.$inferSelect;
export type NotificationDeliveryRow = typeof notificationDeliveries.$inferSelect;
export type NotificationPreferenceRow = typeof notificationPreferences.$inferSelect;

export interface PendingDeliveryRow {
  deliveryId: string;
  notificationId: string;
  tenantId: string;
  userId: string;
  category: string;
  title: string;
  cardJson: Record<string, unknown>;
  channelType: string;
  attemptCount: number;
  timezone: string;
  preference: NotificationPreference | null;
}

@Injectable()
export class NotificationRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async createNotification(input: {
    tenantId: string;
    userId: string;
    category: NotificationCategory;
    title: string;
    cardJson: Record<string, unknown>;
  }): Promise<NotificationRow> {
    const [row] = await this.db.insert(notifications).values(input).returning();
    if (!row) throw new Error('通知写入失败');
    return row;
  }

  async listNotifications(
    tenantId: string,
    userId: string,
    query: NotificationListQuery,
  ): Promise<{ items: NotificationListItem[]; total: number }> {
    const filters = [eq(notifications.tenantId, tenantId), eq(notifications.userId, userId)];
    if (query.unreadOnly) filters.push(eq(notifications.isRead, false));
    if (query.category) filters.push(eq(notifications.category, query.category));
    const where = and(...filters);

    const rows = await this.db
      .select({
        id: notifications.id,
        category: notifications.category,
        title: notifications.title,
        cardJson: notifications.cardJson,
        isRead: notifications.isRead,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .where(where)
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);

    const totalRows = await this.db.select({ value: count() }).from(notifications).where(where);

    return {
      items: rows.map((row) => ({
        id: row.id,
        category: row.category as NotificationCategory,
        title: row.title,
        card: row.cardJson,
        isRead: row.isRead,
        readAt: row.readAt,
        createdAt: row.createdAt,
      })),
      total: Number(totalRows[0]?.value ?? 0),
    };
  }

  async unreadSummary(tenantId: string, userId: string): Promise<{ unread: number; todo: number }> {
    const rows = await this.db
      .select({
        category: notifications.category,
        value: count(),
      })
      .from(notifications)
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          eq(notifications.userId, userId),
          eq(notifications.isRead, false),
        ),
      )
      .groupBy(notifications.category);

    let unread = 0;
    let todo = 0;
    for (const row of rows) {
      unread += Number(row.value);
      if (row.category === 'todo') todo += Number(row.value);
    }
    return { unread, todo };
  }

  async markRead(tenantId: string, userId: string, id: string): Promise<NotificationRow | null> {
    const [row] = await this.db
      .update(notifications)
      .set({
        isRead: true,
        readAt: sql`coalesce(${notifications.readAt}, now())`,
      })
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          eq(notifications.userId, userId),
          eq(notifications.id, id),
        ),
      )
      .returning();
    return row ?? null;
  }

  async markAllRead(tenantId: string, userId: string): Promise<number> {
    const rows = await this.db
      .update(notifications)
      .set({
        isRead: true,
        readAt: sql`coalesce(${notifications.readAt}, now())`,
      })
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          eq(notifications.userId, userId),
          eq(notifications.isRead, false),
        ),
      )
      .returning({ id: notifications.id });
    return rows.length;
  }

  async getPreference(tenantId: string, userId: string): Promise<NotificationPreferenceRow | null> {
    const rows = await this.db
      .select()
      .from(notificationPreferences)
      .where(
        and(
          eq(notificationPreferences.tenantId, tenantId),
          eq(notificationPreferences.userId, userId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async upsertPreference(
    tenantId: string,
    userId: string,
    preference: NotificationPreference,
  ): Promise<NotificationPreferenceRow> {
    const [row] = await this.db
      .insert(notificationPreferences)
      .values({
        tenantId,
        userId,
        channelPriority: preference.channelPriority,
        dndEnabled: preference.dndEnabled,
        dndStart: preference.dndStart,
        dndEnd: preference.dndEnd,
        guidePush: preference.guidePush,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: notificationPreferences.userId,
        set: {
          tenantId,
          channelPriority: preference.channelPriority,
          dndEnabled: preference.dndEnabled,
          dndStart: preference.dndStart,
          dndEnd: preference.dndEnd,
          guidePush: preference.guidePush,
          updatedAt: new Date(),
        },
      })
      .returning();
    if (!row) throw new Error('通知偏好写入失败');
    return row;
  }

  async listActiveChannelTypes(tenantId: string, userId: string): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ channelType: userIdentities.channelType })
      .from(userIdentities)
      .where(
        and(
          eq(userIdentities.tenantId, tenantId),
          eq(userIdentities.userId, userId),
          eq(userIdentities.status, 'active'),
        ),
      );
    return rows.map((row) => row.channelType);
  }

  async listConfigAdminIds(tenantId: string, userIds: string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const allowed = new Set<string>();

    const superAdmins = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.status, 'active'),
          eq(users.isSuperAdmin, true),
          inArray(users.id, userIds),
        ),
      );
    for (const row of superAdmins) allowed.add(row.id);

    const roleAdmins = await this.db
      .selectDistinct({ id: users.id })
      .from(users)
      .innerJoin(
        roleAssignments,
        and(
          eq(roleAssignments.tenantId, users.tenantId),
          eq(roleAssignments.subjectType, 'user'),
          eq(roleAssignments.subjectId, users.id),
        ),
      )
      .innerJoin(
        roles,
        and(
          eq(roles.tenantId, users.tenantId),
          eq(roles.id, roleAssignments.roleId),
          eq(roles.isConfigAdmin, true),
        ),
      )
      .where(
        and(eq(users.tenantId, tenantId), eq(users.status, 'active'), inArray(users.id, userIds)),
      );
    for (const row of roleAdmins) allowed.add(row.id);

    return userIds.filter((id) => allowed.has(id));
  }

  async getTenantTimezone(tenantId: string): Promise<string> {
    const rows = await this.db
      .select({ timezone: tenants.timezone })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return rows[0]?.timezone ?? 'Asia/Shanghai';
  }

  async countGuideNotificationsSince(
    tenantId: string,
    userId: string,
    since: Date,
  ): Promise<number> {
    const rows = await this.db
      .select({ value: count() })
      .from(notifications)
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          eq(notifications.userId, userId),
          eq(notifications.category, 'guide'),
          gte(notifications.createdAt, since),
        ),
      );
    return Number(rows[0]?.value ?? 0);
  }

  async insertDelivery(input: {
    notificationId: string;
    channelType: string;
    status: 'pending' | 'sent' | 'failed' | 'skipped';
    errorMessage?: string | null;
    nextAttemptAt?: Date | null;
    attemptCount?: number;
    sentAt?: Date | null;
  }): Promise<NotificationDeliveryRow> {
    const [row] = await this.db.insert(notificationDeliveries).values(input).returning();
    if (!row) throw new Error('通知投递记录写入失败');
    return row;
  }

  async updateDelivery(
    id: string,
    patch: Partial<{
      status: 'pending' | 'sent' | 'failed' | 'skipped';
      errorMessage: string | null;
      nextAttemptAt: Date | null;
      attemptCount: number;
      sentAt: Date | null;
    }>,
  ): Promise<void> {
    await this.db
      .update(notificationDeliveries)
      .set(patch)
      .where(eq(notificationDeliveries.id, id));
  }

  async listPendingDeliveries(now: Date, limit: number): Promise<PendingDeliveryRow[]> {
    const rows = await this.db
      .select({
        deliveryId: notificationDeliveries.id,
        notificationId: notifications.id,
        tenantId: notifications.tenantId,
        userId: notifications.userId,
        category: notifications.category,
        title: notifications.title,
        cardJson: notifications.cardJson,
        channelType: notificationDeliveries.channelType,
        attemptCount: notificationDeliveries.attemptCount,
        timezone: tenants.timezone,
        prefChannelPriority: notificationPreferences.channelPriority,
        prefDndEnabled: notificationPreferences.dndEnabled,
        prefDndStart: notificationPreferences.dndStart,
        prefDndEnd: notificationPreferences.dndEnd,
        prefGuidePush: notificationPreferences.guidePush,
      })
      .from(notificationDeliveries)
      .innerJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId))
      .innerJoin(tenants, eq(tenants.id, notifications.tenantId))
      .leftJoin(
        notificationPreferences,
        and(
          eq(notificationPreferences.userId, notifications.userId),
          eq(notificationPreferences.tenantId, notifications.tenantId),
        ),
      )
      .where(
        and(
          eq(notificationDeliveries.status, 'pending'),
          lte(notificationDeliveries.nextAttemptAt, now),
        ),
      )
      .orderBy(asc(notificationDeliveries.nextAttemptAt))
      .limit(limit);

    return rows.map((row) => ({
      deliveryId: row.deliveryId,
      notificationId: row.notificationId,
      tenantId: row.tenantId,
      userId: row.userId,
      category: row.category,
      title: row.title,
      cardJson: row.cardJson,
      channelType: row.channelType,
      attemptCount: row.attemptCount,
      timezone: row.timezone,
      preference:
        row.prefChannelPriority === null
          ? null
          : {
              channelPriority: row.prefChannelPriority as NotificationPreference['channelPriority'],
              dndEnabled: row.prefDndEnabled ?? true,
              dndStart: row.prefDndStart ?? '22:00',
              dndEnd: row.prefDndEnd ?? '07:30',
              guidePush: row.prefGuidePush ?? true,
            },
    }));
  }
}
