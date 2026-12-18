import { and, asc, eq, inArray } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { users } from '../../common/db/schema/auth';
import {
  collabScheduleCompletions,
  collabScheduleParticipants,
  collabScheduleReminders,
  collabSchedules,
} from '../../common/db/schema/collab';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { NotificationService } from '../notify/notification.service';
import {
  expandScheduleOccurrences,
  isOccurrenceStart,
  validateRecurrenceRule,
} from './collab.recurrence';
import type {
  CompleteScheduleInput,
  CreateScheduleInput,
  ScheduleListQueryInput,
} from './collab.schemas';

@Injectable()
export class CollabSchedulesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
  ) {}

  private async assertParticipantsExist(tenantId: string, userIds: string[]): Promise<void> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return;
    const rows = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.status, 'active'),
          eq(users.isServiceAccount, false),
          inArray(users.id, unique),
        ),
      );
    if (rows.length !== unique.length) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '参与人不存在或已停用', 400);
    }
  }

  private async assertCanAccess(
    auth: AuthContext,
    schedule: typeof collabSchedules.$inferSelect,
  ): Promise<void> {
    if (auth.currentUser.isConfigAdmin || schedule.organizerId === auth.user.id) return;
    const rows = await this.db
      .select({ id: collabScheduleParticipants.id })
      .from(collabScheduleParticipants)
      .where(
        and(
          eq(collabScheduleParticipants.tenantId, auth.tenant.id),
          eq(collabScheduleParticipants.scheduleId, schedule.id),
          eq(collabScheduleParticipants.userId, auth.user.id),
        ),
      )
      .limit(1);
    if (rows.length === 0) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权访问该日程', 403);
    }
  }

  private async loadParticipants(tenantId: string, scheduleIds: string[]) {
    if (scheduleIds.length === 0) return [];
    return this.db
      .select({
        scheduleId: collabScheduleParticipants.scheduleId,
        userId: collabScheduleParticipants.userId,
        name: users.name,
        username: users.username,
      })
      .from(collabScheduleParticipants)
      .innerJoin(users, eq(collabScheduleParticipants.userId, users.id))
      .where(
        and(
          eq(collabScheduleParticipants.tenantId, tenantId),
          inArray(collabScheduleParticipants.scheduleId, scheduleIds),
        ),
      )
      .orderBy(asc(collabScheduleParticipants.createdAt));
  }

  async create(auth: AuthContext, input: CreateScheduleInput) {
    const participantIds = [...new Set([auth.user.id, ...input.participantIds])];
    await this.assertParticipantsExist(auth.tenant.id, participantIds);
    const recurrenceRule = validateRecurrenceRule(input.recurrenceRule ?? null);
    const reminderMinutes = input.reminderMinutes === undefined ? 15 : input.reminderMinutes;
    const [schedule] = await this.db
      .insert(collabSchedules)
      .values({
        tenantId: auth.tenant.id,
        title: input.title,
        description: input.description,
        location: input.location ?? null,
        startAt: input.startAt,
        endAt: input.endAt,
        allDay: input.allDay,
        organizerId: auth.user.id,
        recurrenceRule,
        reminderMinutes,
      })
      .returning();
    if (!schedule) throw new Error('日程创建失败');
    await this.db
      .insert(collabScheduleParticipants)
      .values(
        participantIds.map((userId) => ({
          tenantId: auth.tenant.id,
          scheduleId: schedule.id,
          userId,
        })),
      )
      .onConflictDoNothing();
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.schedule.create',
      targetType: 'collab_schedule',
      targetId: schedule.id,
      detail: {
        title: schedule.title,
        startAt: schedule.startAt.toISOString(),
        endAt: schedule.endAt.toISOString(),
        recurrenceRule,
        participantCount: participantIds.length,
      },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.detail(auth, schedule.id);
  }

  async list(auth: AuthContext, query: ScheduleListQueryInput) {
    const now = new Date();
    const from =
      query.from ??
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
    const to =
      query.to ??
      new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1, 0, 0, 0, 0));
    if (to.getTime() <= from.getTime()) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '结束时间必须晚于开始时间', 400);
    }
    if (to.getTime() - from.getTime() > 370 * 86_400_000) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '日程查询范围不能超过 370 天', 400);
    }
    const participantRows = await this.db
      .select({ scheduleId: collabScheduleParticipants.scheduleId })
      .from(collabScheduleParticipants)
      .where(
        and(
          eq(collabScheduleParticipants.tenantId, auth.tenant.id),
          eq(collabScheduleParticipants.userId, auth.user.id),
        ),
      );
    const scheduleIds = participantRows.map((row) => row.scheduleId);
    const scheduleRows =
      scheduleIds.length > 0
        ? await this.db
            .select()
            .from(collabSchedules)
            .where(
              and(
                eq(collabSchedules.tenantId, auth.tenant.id),
                inArray(collabSchedules.id, scheduleIds),
              ),
            )
            .orderBy(asc(collabSchedules.startAt))
        : [];
    const [participants, completionRows] = await Promise.all([
      this.loadParticipants(auth.tenant.id, scheduleIds),
      scheduleIds.length > 0
        ? this.db
            .select({
              scheduleId: collabScheduleCompletions.scheduleId,
              occurrenceStartAt: collabScheduleCompletions.occurrenceStartAt,
              completedAt: collabScheduleCompletions.completedAt,
            })
            .from(collabScheduleCompletions)
            .where(
              and(
                eq(collabScheduleCompletions.tenantId, auth.tenant.id),
                eq(collabScheduleCompletions.userId, auth.user.id),
                inArray(collabScheduleCompletions.scheduleId, scheduleIds),
              ),
            )
        : Promise.resolve([]),
    ]);
    const completionMap = new Map(
      completionRows.map((row) => [
        `${row.scheduleId}:${row.occurrenceStartAt.getTime()}`,
        row.completedAt,
      ]),
    );
    const participantMap = new Map<string, Array<{ userId: string; name: string; username: string }>>();
    for (const row of participants) {
      const list = participantMap.get(row.scheduleId) ?? [];
      list.push({ userId: row.userId, name: row.name, username: row.username });
      participantMap.set(row.scheduleId, list);
    }
    const organizerIds = [...new Set(scheduleRows.map((row) => row.organizerId))];
    const organizerRows =
      organizerIds.length > 0
        ? await this.db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(inArray(users.id, organizerIds))
        : [];
    const organizerMap = new Map(organizerRows.map((row) => [row.id, row.name]));

    const items: Array<{
      scheduleId: string;
      occurrenceStart: Date;
      occurrenceEnd: Date;
      title: string;
      description: string;
      location: string | null;
      allDay: boolean;
      organizerId: string;
      organizerName: string | null;
      recurrenceRule: string | null;
      reminderMinutes: number | null;
      isOrganizer: boolean;
      completed: boolean;
      completedAt: Date | null;
      participants: Array<{ userId: string; name: string; username: string }>;
    }> = [];
    for (const schedule of scheduleRows) {
      const occurrences = expandScheduleOccurrences(schedule, from, to, 500);
      for (const occurrence of occurrences) {
        const completedAt = completionMap.get(`${schedule.id}:${occurrence.start.getTime()}`) ?? null;
        items.push({
          scheduleId: schedule.id,
          occurrenceStart: occurrence.start,
          occurrenceEnd: occurrence.end,
          title: schedule.title,
          description: schedule.description,
          location: schedule.location,
          allDay: schedule.allDay,
          organizerId: schedule.organizerId,
          organizerName: organizerMap.get(schedule.organizerId) ?? null,
          recurrenceRule: schedule.recurrenceRule,
          reminderMinutes: schedule.reminderMinutes,
          isOrganizer: schedule.organizerId === auth.user.id,
          completed: Boolean(completedAt),
          completedAt,
          participants: participantMap.get(schedule.id) ?? [],
        });
        if (items.length >= 1000) break;
      }
      if (items.length >= 1000) break;
    }
    items.sort((a, b) => a.occurrenceStart.getTime() - b.occurrenceStart.getTime());
    return { from, to, items };
  }

  async detail(auth: AuthContext, id: string) {
    const [schedule] = await this.db
      .select()
      .from(collabSchedules)
      .where(and(eq(collabSchedules.tenantId, auth.tenant.id), eq(collabSchedules.id, id)))
      .limit(1);
    if (!schedule) throw new AppException(ERROR_CODES.NOT_FOUND, '日程不存在', 404);
    await this.assertCanAccess(auth, schedule);
    const participants = await this.loadParticipants(auth.tenant.id, [id]);
    const completionRows = await this.db
      .select({
        occurrenceStartAt: collabScheduleCompletions.occurrenceStartAt,
        completedAt: collabScheduleCompletions.completedAt,
      })
      .from(collabScheduleCompletions)
      .where(
        and(
          eq(collabScheduleCompletions.tenantId, auth.tenant.id),
          eq(collabScheduleCompletions.scheduleId, id),
          eq(collabScheduleCompletions.userId, auth.user.id),
        ),
      );
    const organizerRows = await this.db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.tenantId, auth.tenant.id), eq(users.id, schedule.organizerId)))
      .limit(1);
    return {
      id: schedule.id,
      title: schedule.title,
      description: schedule.description,
      location: schedule.location,
      startAt: schedule.startAt,
      endAt: schedule.endAt,
      allDay: schedule.allDay,
      organizerId: schedule.organizerId,
      organizerName: organizerRows[0]?.name ?? null,
      recurrenceRule: schedule.recurrenceRule,
      reminderMinutes: schedule.reminderMinutes,
      isOrganizer: schedule.organizerId === auth.user.id,
      createdAt: schedule.createdAt,
      participants: participants.map((row) => ({
        userId: row.userId,
        name: row.name,
        username: row.username,
      })),
      completions: completionRows.map((row) => ({
        occurrenceStart: row.occurrenceStartAt,
        completedAt: row.completedAt,
      })),
    };
  }

  async complete(auth: AuthContext, id: string, input: CompleteScheduleInput) {
    const [schedule] = await this.db
      .select()
      .from(collabSchedules)
      .where(and(eq(collabSchedules.tenantId, auth.tenant.id), eq(collabSchedules.id, id)))
      .limit(1);
    if (!schedule) throw new AppException(ERROR_CODES.NOT_FOUND, '日程不存在', 404);
    await this.assertCanAccess(auth, schedule);
    const occurrenceStart = input.occurrenceStart;
    if (!isOccurrenceStart(schedule, occurrenceStart)) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '指定的日程实例不存在', 400);
    }
    const existing = await this.db
      .select({ completedAt: collabScheduleCompletions.completedAt })
      .from(collabScheduleCompletions)
      .where(
        and(
          eq(collabScheduleCompletions.tenantId, auth.tenant.id),
          eq(collabScheduleCompletions.scheduleId, id),
          eq(collabScheduleCompletions.userId, auth.user.id),
          eq(collabScheduleCompletions.occurrenceStartAt, occurrenceStart),
        ),
      )
      .limit(1);
    if (existing[0]) {
      return {
        scheduleId: id,
        occurrenceStart,
        completedAt: existing[0].completedAt,
        alreadyCompleted: true,
      };
    }
    const now = new Date();
    const inserted = await this.db
      .insert(collabScheduleCompletions)
      .values({
        tenantId: auth.tenant.id,
        scheduleId: id,
        userId: auth.user.id,
        occurrenceStartAt: occurrenceStart,
        completedAt: now,
      })
      .onConflictDoNothing()
      .returning({ completedAt: collabScheduleCompletions.completedAt });
    if (inserted[0]) {
      await this.audit.record({
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        channel: auth.via,
        action: 'collab.schedule.complete',
        targetType: 'collab_schedule',
        targetId: id,
        detail: { occurrenceStart: occurrenceStart.toISOString() },
        result: 'ok',
        ip: auth.session.ip,
      });
      return { scheduleId: id, occurrenceStart, completedAt: inserted[0].completedAt, alreadyCompleted: false };
    }
    const retry = await this.db
      .select({ completedAt: collabScheduleCompletions.completedAt })
      .from(collabScheduleCompletions)
      .where(
        and(
          eq(collabScheduleCompletions.tenantId, auth.tenant.id),
          eq(collabScheduleCompletions.scheduleId, id),
          eq(collabScheduleCompletions.userId, auth.user.id),
          eq(collabScheduleCompletions.occurrenceStartAt, occurrenceStart),
        ),
      )
      .limit(1);
    return {
      scheduleId: id,
      occurrenceStart,
      completedAt: retry[0]?.completedAt ?? now,
      alreadyCompleted: true,
    };
  }

  /** Worker 定时调用：按需发送会前提醒，同一用户/日程实例仅提醒一次，已完成实例跳过。 */
  async scanScheduleReminders(now = new Date()): Promise<number> {
    const schedules = await this.db.select().from(collabSchedules);
    let total = 0;
    for (const schedule of schedules) {
      if (schedule.reminderMinutes === null) continue;
      const minutes = schedule.reminderMinutes;
      const horizon = new Date(now.getTime() + (minutes + 1) * 60_000);
      const occurrences = expandScheduleOccurrences(schedule, now, horizon, 100);
      if (occurrences.length === 0) continue;
      const participants = await this.db
        .select({ userId: collabScheduleParticipants.userId })
        .from(collabScheduleParticipants)
        .where(
          and(
            eq(collabScheduleParticipants.tenantId, schedule.tenantId),
            eq(collabScheduleParticipants.scheduleId, schedule.id),
          ),
        );
      if (participants.length === 0) continue;
      for (const occurrence of occurrences) {
        const reminderAt = occurrence.start.getTime() - minutes * 60_000;
        if (reminderAt > now.getTime()) continue;
        if (occurrence.start.getTime() <= now.getTime() - 1000) continue;
        const completions = await this.db
          .select({ userId: collabScheduleCompletions.userId })
          .from(collabScheduleCompletions)
          .where(
            and(
              eq(collabScheduleCompletions.tenantId, schedule.tenantId),
              eq(collabScheduleCompletions.scheduleId, schedule.id),
              eq(collabScheduleCompletions.occurrenceStartAt, occurrence.start),
            ),
          );
        const completedSet = new Set(completions.map((row) => row.userId));
        const targetUserIds = participants
          .map((row) => row.userId)
          .filter((userId) => !completedSet.has(userId));
        if (targetUserIds.length === 0) continue;
        const inserted = await this.db
          .insert(collabScheduleReminders)
          .values(
            targetUserIds.map((userId) => ({
              tenantId: schedule.tenantId,
              scheduleId: schedule.id,
              userId,
              occurrenceStartAt: occurrence.start,
              sentAt: now,
            })),
          )
          .onConflictDoNothing()
          .returning({ userId: collabScheduleReminders.userId });
        if (inserted.length === 0) continue;
        try {
          await this.notifications.publish({
            tenantId: schedule.tenantId,
            userIds: inserted.map((row) => row.userId),
            category: 'todo',
            title: `日程提醒：${schedule.title}`,
            body: `${occurrence.start.toISOString()}${schedule.location ? ` · ${schedule.location}` : ''}`,
            now,
          });
        } catch {
          // 通知失败保留提醒台账，避免重复提醒
        }
        total += inserted.length;
      }
    }
    return total;
  }
}