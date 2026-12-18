import { and, asc, count, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import * as XLSX from 'xlsx';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission, hasPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { users } from '../../common/db/schema/auth';
import { employments, orgUnits } from '../../common/db/schema/org';
import {
  collabAnnouncementReads,
  collabAnnouncementRecipients,
  collabAnnouncements,
} from '../../common/db/schema/collab';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { NotificationService } from '../notify/notification.service';
import type {
  AnnouncementListQueryInput,
  CreateAnnouncementInput,
} from './collab.schemas';

function ltreeArrayLiteral(paths: string[]): string {
  return `{${paths.map((path) => `"${path.replace(/"/g, '')}"`).join(',')}}`;
}

@Injectable()
export class CollabAnnouncementsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
  ) {}

  private async resolveTargetOrgs(auth: AuthContext, orgIds: string[]) {
    const uniqueIds = [...new Set(orgIds)];
    if (uniqueIds.length === 0) return [];
    const rows = await this.db
      .select({ id: orgUnits.id, name: orgUnits.name, path: orgUnits.path })
      .from(orgUnits)
      .where(
        and(
          eq(orgUnits.tenantId, auth.tenant.id),
          inArray(orgUnits.id, uniqueIds),
          eq(orgUnits.status, 'active'),
        ),
      );
    if (rows.length !== uniqueIds.length) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '公告目标部门不存在或已停用', 400);
    }
    return rows;
  }

  private async resolveRecipientIds(
    tenantId: string,
    targetAll: boolean,
    orgIds: string[],
    orgPaths: string[],
  ): Promise<string[]> {
    if (targetAll) {
      const rows = await this.db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.tenantId, tenantId),
            eq(users.status, 'active'),
            eq(users.isServiceAccount, false),
          ),
        );
      return rows.map((row) => row.id);
    }
    if (orgPaths.length === 0 || orgIds.length === 0) return [];
    const pathArray = ltreeArrayLiteral(orgPaths);
    const rows = await this.db
      .selectDistinct({ id: users.id })
      .from(employments)
      .innerJoin(orgUnits, eq(employments.orgUnitId, orgUnits.id))
      .innerJoin(users, eq(employments.userId, users.id))
      .where(
        and(
          eq(employments.tenantId, tenantId),
          isNull(employments.endAt),
          eq(users.status, 'active'),
          eq(users.isServiceAccount, false),
          sql`${orgUnits.path} <@ ANY(${pathArray}::ltree[])`,
        ),
      );
    return rows.map((row) => row.id);
  }

  private async isRecipient(tenantId: string, announcementId: string, userId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: collabAnnouncementRecipients.id })
      .from(collabAnnouncementRecipients)
      .where(
        and(
          eq(collabAnnouncementRecipients.tenantId, tenantId),
          eq(collabAnnouncementRecipients.announcementId, announcementId),
          eq(collabAnnouncementRecipients.userId, userId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  private async assertCanView(
    auth: AuthContext,
    announcement: typeof collabAnnouncements.$inferSelect,
  ): Promise<void> {
    if (announcement.publishedBy === auth.user.id || auth.currentUser.isConfigAdmin) return;
    const recipient = await this.isRecipient(auth.tenant.id, announcement.id, auth.user.id);
    if (!recipient) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权查看该公告', 403);
    }
  }

  private assertCanManage(
    auth: AuthContext,
    announcement: typeof collabAnnouncements.$inferSelect,
  ): void {
    if (announcement.publishedBy === auth.user.id) return;
    if (hasPermission(auth.currentUser, 'collab:announcement:manage')) return;
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅公告发布人或管理员可执行该操作', 403);
  }

  private async buildStats(tenantId: string, announcementIds: string[]) {
    if (announcementIds.length === 0) {
      return { recipientCount: new Map<string, number>(), readCount: new Map<string, number>() };
    }
    const [recipientCounts, readCounts] = await Promise.all([
      this.db
        .select({
          announcementId: collabAnnouncementRecipients.announcementId,
          value: count(),
        })
        .from(collabAnnouncementRecipients)
        .where(
          and(
            eq(collabAnnouncementRecipients.tenantId, tenantId),
            inArray(collabAnnouncementRecipients.announcementId, announcementIds),
          ),
        )
        .groupBy(collabAnnouncementRecipients.announcementId),
      this.db
        .select({
          announcementId: collabAnnouncementReads.announcementId,
          value: count(),
        })
        .from(collabAnnouncementReads)
        .where(
          and(
            eq(collabAnnouncementReads.tenantId, tenantId),
            inArray(collabAnnouncementReads.announcementId, announcementIds),
          ),
        )
        .groupBy(collabAnnouncementReads.announcementId),
    ]);
    return {
      recipientCount: new Map(recipientCounts.map((row) => [row.announcementId, Number(row.value)])),
      readCount: new Map(readCounts.map((row) => [row.announcementId, Number(row.value)])),
    };
  }

  async create(auth: AuthContext, input: CreateAnnouncementInput) {
    assertPermission(auth.currentUser, 'collab:announcement:manage');
    const targetOrgs = input.targetAll ? [] : await this.resolveTargetOrgs(auth, input.targetOrgIds);
    const targetOrgIds = input.targetAll ? [] : targetOrgs.map((org) => org.id);
    const recipientIds = await this.resolveRecipientIds(
      auth.tenant.id,
      input.targetAll,
      targetOrgIds,
      targetOrgs.map((org) => org.path),
    );

    const [announcement] = await this.db
      .insert(collabAnnouncements)
      .values({
        tenantId: auth.tenant.id,
        title: input.title,
        content: input.content,
        pinned: input.pinned,
        targetAll: input.targetAll,
        targetOrgIds,
        publishedBy: auth.user.id,
        publishedAt: new Date(),
      })
      .returning();
    if (!announcement) throw new Error('公告创建失败');
    if (recipientIds.length > 0) {
      await this.db
        .insert(collabAnnouncementRecipients)
        .values(
          recipientIds.map((userId) => ({
            tenantId: auth.tenant.id,
            announcementId: announcement.id,
            userId,
          })),
        )
        .onConflictDoNothing();
    }
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.announcement.publish',
      targetType: 'collab_announcement',
      targetId: announcement.id,
      detail: {
        title: announcement.title,
        targetAll: announcement.targetAll,
        targetOrgIds,
        recipientCount: recipientIds.length,
      },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.detail(auth, announcement.id);
  }

  async list(auth: AuthContext, query: AnnouncementListQueryInput) {
    const conditions: SQL[] = [eq(collabAnnouncements.tenantId, auth.tenant.id)];
    if (!query.includeArchived) conditions.push(eq(collabAnnouncements.status, 'published'));
    const rows = await this.db
      .select()
      .from(collabAnnouncements)
      .where(and(...conditions))
      .orderBy(desc(collabAnnouncements.pinned), desc(collabAnnouncements.publishedAt));
    const visibleRows = rows;
    let recipientAnnouncementIds = new Set<string>();
    if (!auth.currentUser.isConfigAdmin) {
      const recipientRows = await this.db
        .select({ announcementId: collabAnnouncementRecipients.announcementId })
        .from(collabAnnouncementRecipients)
        .where(
          and(
            eq(collabAnnouncementRecipients.tenantId, auth.tenant.id),
            eq(collabAnnouncementRecipients.userId, auth.user.id),
          ),
        );
      recipientAnnouncementIds = new Set(recipientRows.map((row) => row.announcementId));
    }
    const allowed = visibleRows.filter(
      (row) =>
        auth.currentUser.isConfigAdmin ||
        row.publishedBy === auth.user.id ||
        recipientAnnouncementIds.has(row.id),
    );
    const total = allowed.length;
    const start = (query.page - 1) * query.pageSize;
    const pageRows = allowed.slice(start, start + query.pageSize);
    const ids = pageRows.map((row) => row.id);
    const [stats, readRows, publisherRows] = await Promise.all([
      this.buildStats(auth.tenant.id, ids),
      ids.length > 0
        ? this.db
            .select({
              announcementId: collabAnnouncementReads.announcementId,
              readAt: collabAnnouncementReads.readAt,
            })
            .from(collabAnnouncementReads)
            .where(
              and(
                eq(collabAnnouncementReads.tenantId, auth.tenant.id),
                eq(collabAnnouncementReads.userId, auth.user.id),
                inArray(collabAnnouncementReads.announcementId, ids),
              ),
            )
        : Promise.resolve([]),
      pageRows.length > 0
        ? this.db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(
              and(
                eq(users.tenantId, auth.tenant.id),
                inArray(users.id, [...new Set(pageRows.map((row) => row.publishedBy))]),
              ),
            )
        : Promise.resolve([]),
    ]);
    const readMap = new Map(readRows.map((row) => [row.announcementId, row.readAt]));
    const publisherMap = new Map(publisherRows.map((row) => [row.id, row.name]));
    return {
      items: pageRows.map((row) => {
        const recipientCount = stats.recipientCount.get(row.id) ?? 0;
        const readCount = stats.readCount.get(row.id) ?? 0;
        const readAt = readMap.get(row.id) ?? null;
        return {
          id: row.id,
          title: row.title,
          content: row.content,
          pinned: row.pinned,
          status: row.status,
          targetAll: row.targetAll,
          targetOrgIds: row.targetOrgIds,
          publishedBy: row.publishedBy,
          publisherName: publisherMap.get(row.publishedBy) ?? null,
          publishedAt: row.publishedAt,
          isRead: Boolean(readAt),
          readAt,
          recipientCount,
          readCount,
          unreadCount: Math.max(0, recipientCount - readCount),
        };
      }),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async detail(auth: AuthContext, id: string) {
    const [announcement] = await this.db
      .select()
      .from(collabAnnouncements)
      .where(and(eq(collabAnnouncements.tenantId, auth.tenant.id), eq(collabAnnouncements.id, id)))
      .limit(1);
    if (!announcement) throw new AppException(ERROR_CODES.NOT_FOUND, '公告不存在', 404);
    await this.assertCanView(auth, announcement);
    const [stats, readRows, publisherRows] = await Promise.all([
      this.buildStats(auth.tenant.id, [id]),
      this.db
        .select({ readAt: collabAnnouncementReads.readAt })
        .from(collabAnnouncementReads)
        .where(
          and(
            eq(collabAnnouncementReads.tenantId, auth.tenant.id),
            eq(collabAnnouncementReads.announcementId, id),
            eq(collabAnnouncementReads.userId, auth.user.id),
          ),
        )
        .limit(1),
      this.db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.tenantId, auth.tenant.id), eq(users.id, announcement.publishedBy)))
        .limit(1),
    ]);
    const recipientCount = stats.recipientCount.get(id) ?? 0;
    const readCount = stats.readCount.get(id) ?? 0;
    const readAt = readRows[0]?.readAt ?? null;
    return {
      id: announcement.id,
      title: announcement.title,
      content: announcement.content,
      pinned: announcement.pinned,
      status: announcement.status,
      targetAll: announcement.targetAll,
      targetOrgIds: announcement.targetOrgIds,
      publishedBy: announcement.publishedBy,
      publisherName: publisherRows[0]?.name ?? null,
      publishedAt: announcement.publishedAt,
      isRead: Boolean(readAt),
      readAt,
      recipientCount,
      readCount,
      unreadCount: Math.max(0, recipientCount - readCount),
      canManage: auth.currentUser.isConfigAdmin || announcement.publishedBy === auth.user.id,
    };
  }

  async markRead(auth: AuthContext, id: string) {
    const [announcement] = await this.db
      .select()
      .from(collabAnnouncements)
      .where(and(eq(collabAnnouncements.tenantId, auth.tenant.id), eq(collabAnnouncements.id, id)))
      .limit(1);
    if (!announcement) throw new AppException(ERROR_CODES.NOT_FOUND, '公告不存在', 404);
    await this.assertCanView(auth, announcement);

    const existingRows = await this.db
      .select({ readAt: collabAnnouncementReads.readAt })
      .from(collabAnnouncementReads)
      .where(
        and(
          eq(collabAnnouncementReads.tenantId, auth.tenant.id),
          eq(collabAnnouncementReads.announcementId, id),
          eq(collabAnnouncementReads.userId, auth.user.id),
        ),
      )
      .limit(1);
    let readAt = existingRows[0]?.readAt;
    let alreadyRead = Boolean(readAt);
    if (!readAt) {
      const inserted = await this.db
        .insert(collabAnnouncementReads)
        .values({
          tenantId: auth.tenant.id,
          announcementId: id,
          userId: auth.user.id,
          readAt: new Date(),
        })
        .onConflictDoNothing()
        .returning({ readAt: collabAnnouncementReads.readAt });
      if (inserted[0]) {
        readAt = inserted[0].readAt;
        alreadyRead = false;
      } else {
        const retry = await this.db
          .select({ readAt: collabAnnouncementReads.readAt })
          .from(collabAnnouncementReads)
          .where(
            and(
              eq(collabAnnouncementReads.tenantId, auth.tenant.id),
              eq(collabAnnouncementReads.announcementId, id),
              eq(collabAnnouncementReads.userId, auth.user.id),
            ),
          )
          .limit(1);
        readAt = retry[0]?.readAt ?? new Date();
        alreadyRead = true;
      }
    }
    return { announcementId: id, readAt, alreadyRead };
  }

  private async listReceipts(auth: AuthContext, id: string) {
    const [announcement] = await this.db
      .select()
      .from(collabAnnouncements)
      .where(and(eq(collabAnnouncements.tenantId, auth.tenant.id), eq(collabAnnouncements.id, id)))
      .limit(1);
    if (!announcement) throw new AppException(ERROR_CODES.NOT_FOUND, '公告不存在', 404);
    this.assertCanManage(auth, announcement);

    const recipientRows = await this.db
      .select({
        userId: users.id,
        name: users.name,
        username: users.username,
        readAt: collabAnnouncementReads.readAt,
      })
      .from(collabAnnouncementRecipients)
      .innerJoin(users, eq(collabAnnouncementRecipients.userId, users.id))
      .leftJoin(
        collabAnnouncementReads,
        and(
          eq(collabAnnouncementReads.announcementId, collabAnnouncementRecipients.announcementId),
          eq(collabAnnouncementReads.userId, collabAnnouncementRecipients.userId),
        ),
      )
      .where(
        and(
          eq(collabAnnouncementRecipients.tenantId, auth.tenant.id),
          eq(collabAnnouncementRecipients.announcementId, id),
        ),
      )
      .orderBy(asc(collabAnnouncementRecipients.createdAt));
    const read = recipientRows
      .filter((row) => row.readAt)
      .map((row) => ({
        userId: row.userId,
        name: row.name,
        username: row.username,
        readAt: row.readAt,
      }));
    const unread = recipientRows
      .filter((row) => !row.readAt)
      .map((row) => ({ userId: row.userId, name: row.name, username: row.username }));
    return { announcement, recipientRows, read, unread };
  }

  async receipts(auth: AuthContext, id: string) {
    const { announcement, read, unread } = await this.listReceipts(auth, id);
    return {
      announcementId: id,
      title: announcement.title,
      recipientCount: read.length + unread.length,
      readCount: read.length,
      unreadCount: unread.length,
      read,
      unread,
    };
  }

  async exportUnread(auth: AuthContext, id: string): Promise<{ buffer: Buffer; filename: string }> {
    const { announcement, unread } = await this.listReceipts(auth, id);
    const rows = [
      ['姓名', '用户名', '公告标题', '状态'],
      ...unread.map((row) => [row.name, row.username, announcement.title, '未读']),
    ];
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, '未读名单');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return { buffer, filename: `announcement-unread-${announcement.id.slice(0, 8)}.xlsx` };
  }

  async remindUnread(auth: AuthContext, id: string) {
    const { announcement, unread } = await this.listReceipts(auth, id);
    if (unread.length === 0) {
      return { announcementId: id, reminded: 0, notificationIds: [] as string[] };
    }
    const result = await this.notifications.publish({
      tenantId: auth.tenant.id,
      userIds: unread.map((row) => row.userId),
      category: 'todo',
      title: `公告催阅：${announcement.title}`,
      body: announcement.content.slice(0, 200),
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.announcement.remind',
      targetType: 'collab_announcement',
      targetId: id,
      detail: { reminded: unread.length },
      result: 'ok',
      ip: auth.session.ip,
    });
    return { announcementId: id, reminded: unread.length, notificationIds: result.notificationIds };
  }
}