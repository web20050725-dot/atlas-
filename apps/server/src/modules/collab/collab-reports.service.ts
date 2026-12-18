import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { hasPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { users } from '../../common/db/schema/auth';
import { employments, orgUnits } from '../../common/db/schema/org';
import { tenants } from '../../common/db/schema/system';
import {
  collabLeaveDays,
  collabReportComments,
  collabReportReminders,
  collabReports,
} from '../../common/db/schema/collab';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { NotificationService } from '../notify/notification.service';
import {
  fallbackTimeZone,
  findReportTemplate,
  localDateTimeParts,
  REPORT_TEMPLATES,
} from './collab.templates';
import type {
  CreateLeaveDaysInput,
  CreateReportInput,
  MissingReportQueryInput,
  ReportCommentInput,
  ReportListQueryInput,
  ReviewReportInput,
} from './collab.schemas';

function ltreeArrayLiteral(paths: string[]): string {
  return `{${paths.map((path) => `"${path.replace(/"/g, '')}"`).join(',')}}`;
}

@Injectable()
export class CollabReportsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
  ) {}

  private async tenantTimezone(tenantId: string): Promise<string> {
    const rows = await this.db
      .select({ timezone: tenants.timezone })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return rows[0]?.timezone || fallbackTimeZone();
  }

  templates() {
    return REPORT_TEMPLATES;
  }

  private async subordinateUserIds(auth: AuthContext): Promise<Set<string>> {
    if (auth.currentUser.isConfigAdmin) return new Set();
    const leaderOrgs = await this.db
      .select({ id: orgUnits.id, path: orgUnits.path })
      .from(orgUnits)
      .where(
        and(
          eq(orgUnits.tenantId, auth.tenant.id),
          eq(orgUnits.leaderId, auth.user.id),
          eq(orgUnits.status, 'active'),
        ),
      );
    const ids = new Set<string>();
    const managedRows = await this.db
      .select({ userId: employments.userId })
      .from(employments)
      .where(
        and(
          eq(employments.tenantId, auth.tenant.id),
          eq(employments.managerId, auth.user.id),
          isNull(employments.endAt),
        ),
      );
    for (const row of managedRows) ids.add(row.userId);
    if (leaderOrgs.length > 0) {
      const pathArray = ltreeArrayLiteral(leaderOrgs.map((org) => org.path));
      const orgMemberRows = await this.db
        .selectDistinct({ userId: employments.userId })
        .from(employments)
        .innerJoin(orgUnits, eq(employments.orgUnitId, orgUnits.id))
        .where(
          and(
            eq(employments.tenantId, auth.tenant.id),
            isNull(employments.endAt),
            sql`${orgUnits.path} <@ ANY(${pathArray}::ltree[])`,
          ),
        );
      for (const row of orgMemberRows) ids.add(row.userId);
    }
    ids.delete(auth.user.id);
    return ids;
  }

  private async canAccessReport(
    auth: AuthContext,
    report: typeof collabReports.$inferSelect,
    requireReviewer = false,
  ): Promise<boolean> {
    if (auth.currentUser.isConfigAdmin) return true;
    if (!requireReviewer && report.authorId === auth.user.id) return true;
    if (!hasPermission(auth.currentUser, 'collab:report:review')) return false;
    const subordinates = await this.subordinateUserIds(auth);
    return report.authorId === auth.user.id || subordinates.has(report.authorId);
  }

  private async getReportRow(tenantId: string, id: string) {
    const rows = await this.db
      .select()
      .from(collabReports)
      .where(and(eq(collabReports.tenantId, tenantId), eq(collabReports.id, id)))
      .limit(1);
    const report = rows[0];
    if (!report) throw new AppException(ERROR_CODES.NOT_FOUND, '汇报不存在', 404);
    return report;
  }

  private async buildReportView(
    auth: AuthContext,
    report: typeof collabReports.$inferSelect,
    withComments = false,
  ) {
    const [authorRows, reviewerRows, orgRows, commentCountRows] = await Promise.all([
      this.db
        .select({ id: users.id, name: users.name, username: users.username })
        .from(users)
        .where(and(eq(users.tenantId, auth.tenant.id), eq(users.id, report.authorId)))
        .limit(1),
      report.reviewerId
        ? this.db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(and(eq(users.tenantId, auth.tenant.id), eq(users.id, report.reviewerId)))
            .limit(1)
        : Promise.resolve([]),
      report.orgUnitId
        ? this.db
            .select({ id: orgUnits.id, name: orgUnits.name })
            .from(orgUnits)
            .where(eq(orgUnits.id, report.orgUnitId))
            .limit(1)
        : Promise.resolve([]),
      this.db
        .select({ value: count() })
        .from(collabReportComments)
        .where(
          and(
            eq(collabReportComments.tenantId, auth.tenant.id),
            eq(collabReportComments.reportId, report.id),
          ),
        ),
    ]);
    const template = findReportTemplate(report.templateCode);
    let comments:
      | Array<{
          id: string;
          authorId: string;
          authorName: string | null;
          content: string;
          createdAt: Date;
        }>
      | undefined;
    if (withComments) {
      const commentRows = await this.db
        .select({
          id: collabReportComments.id,
          authorId: collabReportComments.authorId,
          authorName: users.name,
          content: collabReportComments.content,
          createdAt: collabReportComments.createdAt,
        })
        .from(collabReportComments)
        .leftJoin(users, eq(collabReportComments.authorId, users.id))
        .where(
          and(
            eq(collabReportComments.tenantId, auth.tenant.id),
            eq(collabReportComments.reportId, report.id),
          ),
        )
        .orderBy(asc(collabReportComments.createdAt));
      comments = commentRows.map((row) => ({
        id: row.id,
        authorId: row.authorId,
        authorName: row.authorName ?? null,
        content: row.content,
        createdAt: row.createdAt,
      }));
    }
    return {
      id: report.id,
      templateCode: report.templateCode,
      templateName: template?.name ?? report.templateCode,
      title: report.title,
      content: report.content,
      dataJson: report.dataJson,
      reportDate: report.reportDate,
      authorId: report.authorId,
      authorName: authorRows[0]?.name ?? null,
      authorUsername: authorRows[0]?.username ?? null,
      orgUnitId: report.orgUnitId,
      orgUnitName: orgRows[0]?.name ?? null,
      status: report.status,
      submittedAt: report.submittedAt,
      reviewerId: report.reviewerId,
      reviewerName: reviewerRows[0]?.name ?? null,
      reviewedAt: report.reviewedAt,
      reviewComment: report.reviewComment,
      commentCount: Number(commentCountRows[0]?.value ?? 0),
      ...(comments ? { comments } : {}),
    };
  }

  async create(auth: AuthContext, input: CreateReportInput) {
    const timezone = await this.tenantTimezone(auth.tenant.id);
    const reportDate = input.reportDate ?? localDateTimeParts(new Date(), timezone).date;
    const existing = await this.db
      .select({ id: collabReports.id })
      .from(collabReports)
      .where(
        and(
          eq(collabReports.tenantId, auth.tenant.id),
          eq(collabReports.authorId, auth.user.id),
          eq(collabReports.templateCode, input.templateCode),
          eq(collabReports.reportDate, reportDate),
        ),
      )
      .limit(1);
    if (existing.length > 0) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '该日期已提交同类汇报，请勿重复提交',
        409,
      );
    }
    const employmentRows = await this.db
      .select({ orgUnitId: employments.orgUnitId })
      .from(employments)
      .where(
        and(
          eq(employments.tenantId, auth.tenant.id),
          eq(employments.userId, auth.user.id),
          isNull(employments.endAt),
        ),
      )
      .orderBy(desc(employments.isPrimary))
      .limit(1);
    const [report] = await this.db
      .insert(collabReports)
      .values({
        tenantId: auth.tenant.id,
        templateCode: input.templateCode,
        title: input.title,
        content: input.content,
        dataJson: input.dataJson,
        reportDate,
        authorId: auth.user.id,
        orgUnitId: employmentRows[0]?.orgUnitId ?? null,
        submittedAt: new Date(),
      })
      .returning();
    if (!report) throw new Error('汇报提交失败');
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.report.submit',
      targetType: 'collab_report',
      targetId: report.id,
      detail: { templateCode: report.templateCode, reportDate: report.reportDate, title: report.title },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.buildReportView(auth, report, true);
  }

  async list(auth: AuthContext, query: ReportListQueryInput) {
    let authorIds: string[] | null = null;
    if (query.scope === 'mine') {
      authorIds = [auth.user.id];
    } else {
      if (!hasPermission(auth.currentUser, 'collab:report:review')) {
        throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '缺少点评权限：collab:report:review', 403);
      }
      if (!auth.currentUser.isConfigAdmin) {
        authorIds = [...(await this.subordinateUserIds(auth))];
        if (authorIds.length === 0) {
          return { items: [], total: 0, page: query.page, pageSize: query.pageSize };
        }
      }
    }
    const conditions = [eq(collabReports.tenantId, auth.tenant.id)];
    if (authorIds !== null) conditions.push(inArray(collabReports.authorId, authorIds));
    if (query.templateCode) conditions.push(eq(collabReports.templateCode, query.templateCode));
    if (query.reportDate) conditions.push(eq(collabReports.reportDate, query.reportDate));
    const where = and(...conditions);
    const [totalRows, rows] = await Promise.all([
      this.db.select({ value: count() }).from(collabReports).where(where),
      this.db
        .select({
          report: collabReports,
          authorName: users.name,
          authorUsername: users.username,
          orgUnitName: orgUnits.name,
        })
        .from(collabReports)
        .leftJoin(users, eq(collabReports.authorId, users.id))
        .leftJoin(orgUnits, eq(collabReports.orgUnitId, orgUnits.id))
        .where(where)
        .orderBy(desc(collabReports.reportDate), desc(collabReports.submittedAt))
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize),
    ]);
    const reportIds = rows.map((row) => row.report.id);
    const commentCounts =
      reportIds.length > 0
        ? await this.db
            .select({ reportId: collabReportComments.reportId, value: count() })
            .from(collabReportComments)
            .where(
              and(
                eq(collabReportComments.tenantId, auth.tenant.id),
                inArray(collabReportComments.reportId, reportIds),
              ),
            )
            .groupBy(collabReportComments.reportId)
        : [];
    const countMap = new Map(commentCounts.map((row) => [row.reportId, Number(row.value)]));
    return {
      items: rows.map((row) => ({
        id: row.report.id,
        templateCode: row.report.templateCode,
        templateName: findReportTemplate(row.report.templateCode)?.name ?? row.report.templateCode,
        title: row.report.title,
        contentPreview: row.report.content.slice(0, 200),
        reportDate: row.report.reportDate,
        authorId: row.report.authorId,
        authorName: row.authorName ?? null,
        authorUsername: row.authorUsername ?? null,
        orgUnitName: row.orgUnitName ?? null,
        status: row.report.status,
        submittedAt: row.report.submittedAt,
        reviewedAt: row.report.reviewedAt,
        reviewComment: row.report.reviewComment,
        commentCount: countMap.get(row.report.id) ?? 0,
      })),
      total: Number(totalRows[0]?.value ?? 0),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async detail(auth: AuthContext, id: string) {
    const report = await this.getReportRow(auth.tenant.id, id);
    if (!(await this.canAccessReport(auth, report))) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权查看该汇报', 403);
    }
    return this.buildReportView(auth, report, true);
  }

  async review(auth: AuthContext, id: string, input: ReviewReportInput) {
    if (!hasPermission(auth.currentUser, 'collab:report:review')) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '缺少点评权限：collab:report:review', 403);
    }
    const report = await this.getReportRow(auth.tenant.id, id);
    if (!(await this.canAccessReport(auth, report, true))) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '该汇报不在你的批阅数据范围内', 403);
    }
    const now = new Date();
    const comment = input.comment.trim();
    const [updated] = await this.db
      .update(collabReports)
      .set({
        status: 'reviewed',
        reviewerId: auth.user.id,
        reviewedAt: now,
        reviewComment: comment || null,
        updatedAt: now,
      })
      .where(and(eq(collabReports.tenantId, auth.tenant.id), eq(collabReports.id, id)))
      .returning();
    if (!updated) throw new Error('汇报批阅失败');
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.report.review',
      targetType: 'collab_report',
      targetId: id,
      detail: { authorId: report.authorId, hasComment: Boolean(comment) },
      result: 'ok',
      ip: auth.session.ip,
    });
    if (report.authorId !== auth.user.id) {
      try {
        await this.notifications.publish({
          tenantId: auth.tenant.id,
          userIds: [report.authorId],
          category: 'todo',
          title: `汇报已批阅：${report.title}`,
          body: comment || '主管已批阅你的汇报',
        });
      } catch {
        // 通知失败不影响批阅结果
      }
    }
    return this.buildReportView(auth, updated, true);
  }

  async addComment(auth: AuthContext, id: string, input: ReportCommentInput) {
    const report = await this.getReportRow(auth.tenant.id, id);
    if (!(await this.canAccessReport(auth, report))) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权评论该汇报', 403);
    }
    const [comment] = await this.db
      .insert(collabReportComments)
      .values({
        tenantId: auth.tenant.id,
        reportId: id,
        authorId: auth.user.id,
        content: input.content,
      })
      .returning();
    if (!comment) throw new Error('评论写入失败');
    if (report.authorId !== auth.user.id) {
      try {
        await this.notifications.publish({
          tenantId: auth.tenant.id,
          userIds: [report.authorId],
          category: 'todo',
          title: `汇报收到新评论：${report.title}`,
          body: input.content.slice(0, 200),
        });
      } catch {
        // 通知失败不影响评论
      }
    }
    return {
      id: comment.id,
      reportId: comment.reportId,
      authorId: comment.authorId,
      authorName: auth.user.name,
      content: comment.content,
      createdAt: comment.createdAt,
    };
  }

  private async audience(tenantId: string) {
    const rows = await this.db
      .selectDistinctOn([users.id], {
        userId: users.id,
        name: users.name,
        username: users.username,
        orgUnitName: orgUnits.name,
        isPrimary: employments.isPrimary,
      })
      .from(users)
      .innerJoin(employments, eq(employments.userId, users.id))
      .innerJoin(orgUnits, eq(employments.orgUnitId, orgUnits.id))
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.status, 'active'),
          eq(users.isServiceAccount, false),
          eq(employments.tenantId, tenantId),
          isNull(employments.endAt),
        ),
      )
      .orderBy(asc(users.id), desc(employments.isPrimary));
    return rows
      .map((row) => ({
        userId: row.userId,
        name: row.name,
        username: row.username,
        orgUnitName: row.orgUnitName,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  private async computeMissing(tenantId: string, reportDate: string, templateCode: string) {
    const [audience, submittedRows, leaveRows] = await Promise.all([
      this.audience(tenantId),
      this.db
        .select({ authorId: collabReports.authorId })
        .from(collabReports)
        .where(
          and(
            eq(collabReports.tenantId, tenantId),
            eq(collabReports.templateCode, templateCode),
            eq(collabReports.reportDate, reportDate),
          ),
        ),
      this.db
        .select({ userId: collabLeaveDays.userId })
        .from(collabLeaveDays)
        .where(
          and(
            eq(collabLeaveDays.tenantId, tenantId),
            eq(collabLeaveDays.leaveDate, reportDate),
          ),
        ),
    ]);
    const submittedSet = new Set(submittedRows.map((row) => row.authorId));
    const leaveSet = new Set(leaveRows.map((row) => row.userId));
    const submitted = audience.filter((row) => submittedSet.has(row.userId));
    const excludedLeave = audience.filter((row) => !submittedSet.has(row.userId) && leaveSet.has(row.userId));
    const missing = audience.filter(
      (row) => !submittedSet.has(row.userId) && !leaveSet.has(row.userId),
    );
    return {
      reportDate,
      templateCode,
      expectedCount: audience.length,
      submittedCount: submitted.length,
      leaveCount: excludedLeave.length,
      missingCount: missing.length,
      missing,
      submitted,
      excludedLeave,
    };
  }

  async missing(auth: AuthContext, query: MissingReportQueryInput) {
    if (!hasPermission(auth.currentUser, 'collab:report:review')) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '缺少点评权限：collab:report:review', 403);
    }
    const timezone = await this.tenantTimezone(auth.tenant.id);
    const reportDate = query.date ?? localDateTimeParts(new Date(), timezone).date;
    const result = await this.computeMissing(auth.tenant.id, reportDate, query.templateCode);
    return { date: result.reportDate, ...result };
  }

  async addLeaveDays(auth: AuthContext, input: CreateLeaveDaysInput) {
    if (!hasPermission(auth.currentUser, 'collab:report:review')) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '缺少点评权限：collab:report:review', 403);
    }
    const userRows = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.tenantId, auth.tenant.id), eq(users.id, input.userId)))
      .limit(1);
    if (userRows.length === 0) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '人员不存在', 404);
    }
    const uniqueDates = [...new Set(input.dates)];
    const inserted = await this.db
      .insert(collabLeaveDays)
      .values(
        uniqueDates.map((leaveDate) => ({
          tenantId: auth.tenant.id,
          userId: input.userId,
          leaveDate,
          reason: input.reason ?? null,
          createdBy: auth.user.id,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: collabLeaveDays.id, leaveDate: collabLeaveDays.leaveDate });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.report.leave_day',
      targetType: 'collab_user',
      targetId: input.userId,
      detail: { dates: uniqueDates, inserted: inserted.length },
      result: 'ok',
      ip: auth.session.ip,
    });
    return {
      userId: input.userId,
      dates: uniqueDates,
      inserted: inserted.length,
      records: inserted,
    };
  }

  /**
   * Worker 周期调用：18:00 后为当日未提交「工作日报」的在职员工发送一次站内提醒，
   * 自动排除停用/无在职任职/请假人员，并通过唯一索引保证每人每日仅提醒一次。
   */
  async scanMissingReportReminders(now = new Date()): Promise<number> {
    const tenantRows = await this.db
      .select({ id: tenants.id, timezone: tenants.timezone })
      .from(tenants);
    let totalReminded = 0;
    for (const tenant of tenantRows) {
      const tz = tenant.timezone || fallbackTimeZone();
      const parts = localDateTimeParts(now, tz);
      if (parts.hour < 17) continue;
      const result = await this.computeMissing(tenant.id, parts.date, 'daily');
      if (result.missing.length === 0) continue;
      const inserted = await this.db
        .insert(collabReportReminders)
        .values(
          result.missing.map((row) => ({
            tenantId: tenant.id,
            userId: row.userId,
            reportDate: parts.date,
            templateCode: 'daily',
            sentAt: now,
          })),
        )
        .onConflictDoNothing()
        .returning({ userId: collabReportReminders.userId });
      if (inserted.length === 0) continue;
      const userIds = inserted.map((row) => row.userId);
      try {
        await this.notifications.publish({
          tenantId: tenant.id,
          userIds,
          category: 'todo',
          title: '工作日报未提交提醒',
          body: `请于今日下班前提交 ${parts.date} 工作日报`,
          now,
        });
      } catch {
        // 即使通知失败也保留提醒记录，避免周期任务重复打扰
      }
      totalReminded += userIds.length;
    }
    return totalReminded;
  }
}