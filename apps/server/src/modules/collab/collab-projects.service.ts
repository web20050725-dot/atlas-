import { and, asc, count, desc, eq, inArray, max } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { hasPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { users } from '../../common/db/schema/auth';
import {
  collabProjectActivities,
  collabProjects,
  collabProjectVersions,
  collabTaskComments,
  collabTasks,
} from '../../common/db/schema/collab';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import type {
  CreateProjectInput,
  CreateProjectVersionInput,
  CreateTaskInput,
  TaskCommentInput,
  UpdateProjectInput,
  UpdateTaskInput,
} from './collab.schemas';

@Injectable()
export class CollabProjectsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private async assertUserActive(tenantId: string, userId: string): Promise<void> {
    const rows = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.id, userId),
          eq(users.status, 'active'),
          eq(users.isServiceAccount, false),
        ),
      )
      .limit(1);
    if (rows.length === 0) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '人员不存在或已停用', 400);
    }
  }

  private async getProjectRow(tenantId: string, id: string) {
    const rows = await this.db
      .select()
      .from(collabProjects)
      .where(and(eq(collabProjects.tenantId, tenantId), eq(collabProjects.id, id)))
      .limit(1);
    const project = rows[0];
    if (!project) throw new AppException(ERROR_CODES.NOT_FOUND, '项目不存在', 404);
    return project;
  }

  private assertCanManage(auth: AuthContext, project: typeof collabProjects.$inferSelect): void {
    if (
      project.ownerId === auth.user.id ||
      project.createdBy === auth.user.id ||
      hasPermission(auth.currentUser, 'collab:project:manage')
    ) {
      return;
    }
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅项目负责人或管理员可执行该操作', 403);
  }

  private async logActivity(
    tenantId: string,
    projectId: string,
    actorId: string,
    action: string,
    detail: Record<string, unknown>,
    taskId?: string | null,
  ): Promise<void> {
    await this.db.insert(collabProjectActivities).values({
      tenantId,
      projectId,
      taskId: taskId ?? null,
      actorId,
      action,
      detailJson: detail,
    });
  }

  private async buildTaskView(task: typeof collabTasks.$inferSelect) {
    const [projectRows, assigneeRows, creatorRows, versionRows] = await Promise.all([
      this.db
        .select({ id: collabProjects.id, code: collabProjects.code, name: collabProjects.name })
        .from(collabProjects)
        .where(eq(collabProjects.id, task.projectId))
        .limit(1),
      task.assigneeId
        ? this.db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(eq(users.id, task.assigneeId))
            .limit(1)
        : Promise.resolve([]),
      this.db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(eq(users.id, task.creatorId))
        .limit(1),
      task.versionId
        ? this.db
            .select({ id: collabProjectVersions.id, name: collabProjectVersions.name })
            .from(collabProjectVersions)
            .where(eq(collabProjectVersions.id, task.versionId))
            .limit(1)
        : Promise.resolve([]),
    ]);
    return {
      id: task.id,
      projectId: task.projectId,
      projectName: projectRows[0]?.name ?? null,
      versionId: task.versionId,
      versionName: versionRows[0]?.name ?? null,
      title: task.title,
      description: task.description,
      status: task.status,
      priority: task.priority,
      assigneeId: task.assigneeId,
      assigneeName: assigneeRows[0]?.name ?? null,
      creatorId: task.creatorId,
      creatorName: creatorRows[0]?.name ?? null,
      dueDate: task.dueDate,
      sort: task.sort,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  }

  async create(auth: AuthContext, input: CreateProjectInput) {
    const ownerId = input.ownerId ?? auth.user.id;
    await this.assertUserActive(auth.tenant.id, ownerId);
    const existing = await this.db
      .select({ id: collabProjects.id })
      .from(collabProjects)
      .where(
        and(eq(collabProjects.tenantId, auth.tenant.id), eq(collabProjects.code, input.code)),
      )
      .limit(1);
    if (existing.length > 0) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '项目编码已存在', 409);
    }
    const [project] = await this.db
      .insert(collabProjects)
      .values({
        tenantId: auth.tenant.id,
        code: input.code,
        name: input.name,
        description: input.description,
        ownerId,
        startDate: input.startDate ?? null,
        endDate: input.endDate ?? null,
        createdBy: auth.user.id,
      })
      .returning();
    if (!project) throw new Error('项目创建失败');
    await this.logActivity(auth.tenant.id, project.id, auth.user.id, 'project.created', {
      code: project.code,
      name: project.name,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.project.create',
      targetType: 'collab_project',
      targetId: project.id,
      detail: { code: project.code, name: project.name },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.detail(auth, project.id);
  }

  async list(auth: AuthContext) {
    const rows = await this.db
      .select()
      .from(collabProjects)
      .where(eq(collabProjects.tenantId, auth.tenant.id))
      .orderBy(desc(collabProjects.updatedAt));
    if (rows.length === 0) return { items: [] };
    const projectIds = rows.map((row) => row.id);
    const [ownerRows, taskCounts] = await Promise.all([
      this.db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, [...new Set(rows.map((row) => row.ownerId))])),
      this.db
        .select({
          projectId: collabTasks.projectId,
          status: collabTasks.status,
          value: count(),
        })
        .from(collabTasks)
        .where(
          and(
            eq(collabTasks.tenantId, auth.tenant.id),
            inArray(collabTasks.projectId, projectIds),
          ),
        )
        .groupBy(collabTasks.projectId, collabTasks.status),
    ]);
    const ownerMap = new Map(ownerRows.map((row) => [row.id, row.name]));
    const countMap = new Map<string, Record<string, number>>();
    for (const row of taskCounts) {
      const record = countMap.get(row.projectId) ?? {};
      record[row.status] = Number(row.value);
      countMap.set(row.projectId, record);
    }
    return {
      items: rows.map((row) => {
        const counts = countMap.get(row.id) ?? {};
        const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
        const done = counts.done ?? 0;
        return {
          id: row.id,
          code: row.code,
          name: row.name,
          description: row.description,
          status: row.status,
          ownerId: row.ownerId,
          ownerName: ownerMap.get(row.ownerId) ?? null,
          startDate: row.startDate,
          endDate: row.endDate,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          taskCount: total,
          doneCount: done,
          progress: total === 0 ? 0 : Math.round((done / total) * 100),
          statusCounts: {
            todo: counts.todo ?? 0,
            in_progress: counts.in_progress ?? 0,
            review: counts.review ?? 0,
            done,
          },
        };
      }),
    };
  }

  async detail(auth: AuthContext, id: string) {
    const project = await this.getProjectRow(auth.tenant.id, id);
    const [versions, tasks, ownerRows, creatorRows] = await Promise.all([
      this.db
        .select()
        .from(collabProjectVersions)
        .where(
          and(
            eq(collabProjectVersions.tenantId, auth.tenant.id),
            eq(collabProjectVersions.projectId, id),
          ),
        )
        .orderBy(asc(collabProjectVersions.sort), asc(collabProjectVersions.createdAt)),
      this.db
        .select()
        .from(collabTasks)
        .where(and(eq(collabTasks.tenantId, auth.tenant.id), eq(collabTasks.projectId, id)))
        .orderBy(asc(collabTasks.sort), asc(collabTasks.createdAt)),
      this.db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(eq(users.id, project.ownerId))
        .limit(1),
      this.db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(eq(users.id, project.createdBy))
        .limit(1),
    ]);
    const assigneeIds = [...new Set(tasks.map((task) => task.assigneeId).filter(Boolean))] as string[];
    const assigneeRows =
      assigneeIds.length > 0
        ? await this.db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(inArray(users.id, assigneeIds))
        : [];
    const assigneeMap = new Map(assigneeRows.map((row) => [row.id, row.name]));
    const versionMap = new Map(versions.map((version) => [version.id, version.name]));
    const taskItems = tasks.map((task) => ({
      id: task.id,
      projectId: task.projectId,
      projectName: project.name,
      versionId: task.versionId,
      versionName: task.versionId ? (versionMap.get(task.versionId) ?? null) : null,
      title: task.title,
      description: task.description,
      status: task.status,
      priority: task.priority,
      assigneeId: task.assigneeId,
      assigneeName: task.assigneeId ? (assigneeMap.get(task.assigneeId) ?? null) : null,
      creatorId: task.creatorId,
      dueDate: task.dueDate,
      sort: task.sort,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    }));
    const statusCounts = {
      todo: taskItems.filter((task) => task.status === 'todo').length,
      in_progress: taskItems.filter((task) => task.status === 'in_progress').length,
      review: taskItems.filter((task) => task.status === 'review').length,
      done: taskItems.filter((task) => task.status === 'done').length,
    };
    return {
      id: project.id,
      code: project.code,
      name: project.name,
      description: project.description,
      status: project.status,
      ownerId: project.ownerId,
      ownerName: ownerRows[0]?.name ?? null,
      createdBy: project.createdBy,
      creatorName: creatorRows[0]?.name ?? null,
      startDate: project.startDate,
      endDate: project.endDate,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      canManage:
        project.ownerId === auth.user.id ||
        project.createdBy === auth.user.id ||
        hasPermission(auth.currentUser, 'collab:project:manage'),
      versions: versions.map((version) => ({
        id: version.id,
        projectId: version.projectId,
        name: version.name,
        startDate: version.startDate,
        endDate: version.endDate,
        status: version.status,
        sort: version.sort,
        taskCount: taskItems.filter((task) => task.versionId === version.id).length,
        doneCount: taskItems.filter((task) => task.versionId === version.id && task.status === 'done')
          .length,
      })),
      tasks: taskItems,
      statusCounts,
      progress:
        taskItems.length === 0 ? 0 : Math.round((statusCounts.done / taskItems.length) * 100),
    };
  }

  async update(auth: AuthContext, id: string, input: UpdateProjectInput) {
    const project = await this.getProjectRow(auth.tenant.id, id);
    this.assertCanManage(auth, project);
    if (input.ownerId) await this.assertUserActive(auth.tenant.id, input.ownerId);
    const startDate = input.startDate === undefined ? project.startDate : input.startDate;
    const endDate = input.endDate === undefined ? project.endDate : input.endDate;
    if (startDate && endDate && endDate < startDate) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '结束日期不能早于开始日期', 400);
    }
    const [updated] = await this.db
      .update(collabProjects)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
        ...(input.startDate !== undefined ? { startDate: input.startDate } : {}),
        ...(input.endDate !== undefined ? { endDate: input.endDate } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(collabProjects.tenantId, auth.tenant.id), eq(collabProjects.id, id)))
      .returning();
    if (!updated) throw new Error('项目更新失败');
    await this.logActivity(auth.tenant.id, id, auth.user.id, 'project.updated', {
      fields: Object.keys(input),
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.project.update',
      targetType: 'collab_project',
      targetId: id,
      detail: { fields: Object.keys(input) },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.detail(auth, id);
  }

  async createVersion(auth: AuthContext, projectId: string, input: CreateProjectVersionInput) {
    const project = await this.getProjectRow(auth.tenant.id, projectId);
    this.assertCanManage(auth, project);
    const sortRows = await this.db
      .select({ value: max(collabProjectVersions.sort) })
      .from(collabProjectVersions)
      .where(
        and(
          eq(collabProjectVersions.tenantId, auth.tenant.id),
          eq(collabProjectVersions.projectId, projectId),
        ),
      );
    const sort = Number(sortRows[0]?.value ?? -1) + 1;
    const [version] = await this.db
      .insert(collabProjectVersions)
      .values({
        tenantId: auth.tenant.id,
        projectId,
        name: input.name,
        startDate: input.startDate ?? null,
        endDate: input.endDate ?? null,
        status: input.status,
        sort,
      })
      .returning();
    if (!version) throw new Error('版本创建失败');
    await this.logActivity(auth.tenant.id, projectId, auth.user.id, 'version.created', {
      versionId: version.id,
      name: version.name,
    });
    return {
      id: version.id,
      projectId: version.projectId,
      name: version.name,
      startDate: version.startDate,
      endDate: version.endDate,
      status: version.status,
      sort: version.sort,
      createdAt: version.createdAt,
    };
  }

  async createTask(auth: AuthContext, projectId: string, input: CreateTaskInput) {
    await this.getProjectRow(auth.tenant.id, projectId);
    if (input.versionId) {
      const versionRows = await this.db
        .select({ id: collabProjectVersions.id })
        .from(collabProjectVersions)
        .where(
          and(
            eq(collabProjectVersions.tenantId, auth.tenant.id),
            eq(collabProjectVersions.id, input.versionId),
            eq(collabProjectVersions.projectId, projectId),
          ),
        )
        .limit(1);
      if (versionRows.length === 0) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '版本不存在或不属于该项目', 400);
      }
    }
    if (input.assigneeId) await this.assertUserActive(auth.tenant.id, input.assigneeId);
    let sort = input.sort;
    if (sort === undefined) {
      const maxRows = await this.db
        .select({ value: max(collabTasks.sort) })
        .from(collabTasks)
        .where(
          and(
            eq(collabTasks.tenantId, auth.tenant.id),
            eq(collabTasks.projectId, projectId),
            eq(collabTasks.status, input.status),
          ),
        );
      sort = Number(maxRows[0]?.value ?? -1) + 1;
    }
    const [task] = await this.db
      .insert(collabTasks)
      .values({
        tenantId: auth.tenant.id,
        projectId,
        versionId: input.versionId ?? null,
        title: input.title,
        description: input.description,
        status: input.status,
        priority: input.priority,
        assigneeId: input.assigneeId ?? null,
        creatorId: auth.user.id,
        dueDate: input.dueDate ?? null,
        sort,
      })
      .returning();
    if (!task) throw new Error('任务创建失败');
    await this.logActivity(
      auth.tenant.id,
      projectId,
      auth.user.id,
      'task.created',
      { title: task.title, status: task.status, priority: task.priority, assigneeId: task.assigneeId },
      task.id,
    );
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.task.create',
      targetType: 'collab_task',
      targetId: task.id,
      detail: { projectId, title: task.title },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.buildTaskView(task);
  }

  private async getTaskRow(tenantId: string, id: string) {
    const rows = await this.db
      .select()
      .from(collabTasks)
      .where(and(eq(collabTasks.tenantId, tenantId), eq(collabTasks.id, id)))
      .limit(1);
    const task = rows[0];
    if (!task) throw new AppException(ERROR_CODES.NOT_FOUND, '任务不存在', 404);
    return task;
  }

  async updateTask(auth: AuthContext, id: string, input: UpdateTaskInput) {
    const task = await this.getTaskRow(auth.tenant.id, id);
    if (input.versionId) {
      const versionRows = await this.db
        .select({ id: collabProjectVersions.id })
        .from(collabProjectVersions)
        .where(
          and(
            eq(collabProjectVersions.tenantId, auth.tenant.id),
            eq(collabProjectVersions.id, input.versionId),
            eq(collabProjectVersions.projectId, task.projectId),
          ),
        )
        .limit(1);
      if (versionRows.length === 0) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '版本不存在或不属于该项目', 400);
      }
    }
    if (input.assigneeId) await this.assertUserActive(auth.tenant.id, input.assigneeId);
    const [updated] = await this.db
      .update(collabTasks)
      .set({
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.versionId !== undefined ? { versionId: input.versionId } : {}),
        ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
        ...(input.sort !== undefined ? { sort: input.sort } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(collabTasks.tenantId, auth.tenant.id), eq(collabTasks.id, id)))
      .returning();
    if (!updated) throw new Error('任务更新失败');
    if (input.status && input.status !== task.status) {
      await this.logActivity(
        auth.tenant.id,
        task.projectId,
        auth.user.id,
        'task.status_changed',
        { title: updated.title, from: task.status, to: input.status },
        id,
      );
    } else {
      await this.logActivity(
        auth.tenant.id,
        task.projectId,
        auth.user.id,
        'task.updated',
        { title: updated.title, fields: Object.keys(input) },
        id,
      );
    }
    return this.buildTaskView(updated);
  }

  async taskDetail(auth: AuthContext, id: string) {
    const task = await this.getTaskRow(auth.tenant.id, id);
    const view = await this.buildTaskView(task);
    const comments = await this.db
      .select({
        id: collabTaskComments.id,
        authorId: collabTaskComments.authorId,
        authorName: users.name,
        content: collabTaskComments.content,
        createdAt: collabTaskComments.createdAt,
      })
      .from(collabTaskComments)
      .leftJoin(users, eq(collabTaskComments.authorId, users.id))
      .where(
        and(
          eq(collabTaskComments.tenantId, auth.tenant.id),
          eq(collabTaskComments.taskId, id),
        ),
      )
      .orderBy(asc(collabTaskComments.createdAt));
    return { ...view, comments };
  }

  async addTaskComment(auth: AuthContext, taskId: string, input: TaskCommentInput) {
    const task = await this.getTaskRow(auth.tenant.id, taskId);
    const [comment] = await this.db
      .insert(collabTaskComments)
      .values({
        tenantId: auth.tenant.id,
        taskId,
        authorId: auth.user.id,
        content: input.content,
      })
      .returning();
    if (!comment) throw new Error('任务评论写入失败');
    await this.logActivity(
      auth.tenant.id,
      task.projectId,
      auth.user.id,
      'comment.created',
      { title: task.title, preview: input.content.slice(0, 120) },
      taskId,
    );
    return {
      id: comment.id,
      taskId: comment.taskId,
      authorId: comment.authorId,
      authorName: auth.user.name,
      content: comment.content,
      createdAt: comment.createdAt,
    };
  }

  async timeline(auth: AuthContext, projectId: string, limit: number) {
    await this.getProjectRow(auth.tenant.id, projectId);
    const rows = await this.db
      .select({
        id: collabProjectActivities.id,
        taskId: collabProjectActivities.taskId,
        actorId: collabProjectActivities.actorId,
        actorName: users.name,
        action: collabProjectActivities.action,
        detailJson: collabProjectActivities.detailJson,
        createdAt: collabProjectActivities.createdAt,
      })
      .from(collabProjectActivities)
      .leftJoin(users, eq(collabProjectActivities.actorId, users.id))
      .where(
        and(
          eq(collabProjectActivities.tenantId, auth.tenant.id),
          eq(collabProjectActivities.projectId, projectId),
        ),
      )
      .orderBy(desc(collabProjectActivities.createdAt))
      .limit(limit);
    return {
      items: rows.map((row) => ({
        id: row.id,
        taskId: row.taskId,
        actorId: row.actorId,
        actorName: row.actorName ?? null,
        action: row.action,
        detail: row.detailJson,
        createdAt: row.createdAt,
      })),
    };
  }
}