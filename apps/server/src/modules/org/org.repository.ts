import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { inviteTokens, users, userIdentities, userSessions } from '../../common/db/schema/auth';
import {
  employments,
  jobGrades,
  orgUnitTypes,
  orgUnits,
  positions,
} from '../../common/db/schema/org';
import { roleAssignments, roles } from '../../common/db/schema/iam';
import { records } from '../../common/db/schema/meta';
import { flowLogs, flowTasks } from '../../common/db/schema/flow';
import { notifications } from '../../common/db/schema/automation';
import type {
  CreateInviteInput,
  EmploymentInput,
  ImportRowInput,
  UpdateUserInput,
  UserListQueryInput,
} from './org.schemas';
import { buildOrgPath, normalizeDate, orgPathSegment } from './org.domain';

type UserRow = typeof users.$inferSelect;
type EmploymentRow = typeof employments.$inferSelect;
type OrgUnitRow = typeof orgUnits.$inferSelect;
type PositionRow = typeof positions.$inferSelect;

export interface UserSummary {
  id: string;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  employeeNo: string | null;
  status: string;
  isSuperAdmin: boolean;
  isServiceAccount: boolean;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  employments: Array<{
    id: string;
    orgUnitId: string;
    orgUnitName: string | null;
    orgUnitCode: string | null;
    positionId: string | null;
    positionName: string | null;
    gradeCode: string | null;
    managerId: string | null;
    isPrimary: boolean;
    startAt: string;
    endAt: string | null;
  }>;
}

@Injectable()
export class OrgRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async listTypes(tenantId: string): Promise<Array<typeof orgUnitTypes.$inferSelect>> {
    return this.db
      .select()
      .from(orgUnitTypes)
      .where(eq(orgUnitTypes.tenantId, tenantId))
      .orderBy(asc(orgUnitTypes.sort), asc(orgUnitTypes.code));
  }

  async listTree(tenantId: string, includeArchived: boolean): Promise<OrgUnitRow[]> {
    const conditions: SQL[] = [eq(orgUnits.tenantId, tenantId)];
    if (!includeArchived) conditions.push(eq(orgUnits.status, 'active'));
    return this.db
      .select()
      .from(orgUnits)
      .where(and(...conditions))
      .orderBy(asc(orgUnits.depth), asc(orgUnits.sort), asc(orgUnits.name));
  }

  async listGrades(tenantId: string): Promise<Array<typeof jobGrades.$inferSelect>> {
    return this.db
      .select()
      .from(jobGrades)
      .where(eq(jobGrades.tenantId, tenantId))
      .orderBy(desc(jobGrades.level), asc(jobGrades.code));
  }

  async listPositions(tenantId: string): Promise<PositionRow[]> {
    return this.db
      .select()
      .from(positions)
      .where(and(eq(positions.tenantId, tenantId), eq(positions.status, 'active')))
      .orderBy(asc(positions.code));
  }

  async getUnitById(tenantId: string, id: string): Promise<OrgUnitRow | null> {
    const rows = await this.db
      .select()
      .from(orgUnits)
      .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async getUnitByCode(tenantId: string, code: string): Promise<OrgUnitRow | null> {
    const rows = await this.db
      .select()
      .from(orgUnits)
      .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.code, code)))
      .limit(1);
    return rows[0] ?? null;
  }

  async getUnitsByIds(tenantId: string, ids: readonly string[]): Promise<OrgUnitRow[]> {
    if (ids.length === 0) return [];
    return this.db
      .select()
      .from(orgUnits)
      .where(and(eq(orgUnits.tenantId, tenantId), inArray(orgUnits.id, [...ids])));
  }

  async getPositionsByIds(tenantId: string, ids: readonly string[]): Promise<PositionRow[]> {
    if (ids.length === 0) return [];
    return this.db
      .select()
      .from(positions)
      .where(and(eq(positions.tenantId, tenantId), inArray(positions.id, [...ids])));
  }

  async getPositionByCode(tenantId: string, code: string): Promise<PositionRow | null> {
    const rows = await this.db
      .select()
      .from(positions)
      .where(and(eq(positions.tenantId, tenantId), eq(positions.code, code)))
      .limit(1);
    return rows[0] ?? null;
  }

  async getGradeByCode(
    tenantId: string,
    code: string,
  ): Promise<typeof jobGrades.$inferSelect | null> {
    const rows = await this.db
      .select()
      .from(jobGrades)
      .where(and(eq(jobGrades.tenantId, tenantId), eq(jobGrades.code, code)))
      .limit(1);
    return rows[0] ?? null;
  }

  async getUserById(tenantId: string, userId: string): Promise<UserRow | null> {
    const rows = await this.db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async getUserByUsername(tenantId: string, username: string): Promise<UserRow | null> {
    const rows = await this.db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, tenantId), eq(users.username, username)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listUsers(
    tenantId: string,
    filters: UserListQueryInput,
  ): Promise<{ items: UserSummary[]; total: number }> {
    const conditions: SQL[] = [eq(users.tenantId, tenantId)];
    if (filters.q) {
      const pattern = `%${filters.q}%`;
      const keyword = or(
        ilike(users.name, pattern),
        ilike(users.username, pattern),
        ilike(users.employeeNo, pattern),
        ilike(users.phone, pattern),
      );
      if (keyword) conditions.push(keyword);
    }
    if (filters.status) conditions.push(eq(users.status, filters.status));

    if (filters.orgId) {
      const org = await this.getUnitById(tenantId, filters.orgId);
      if (!org) return { items: [], total: 0 };
      const orgCondition = filters.includeSub
        ? sql`${orgUnits.path} <@ ${org.path}::ltree`
        : eq(orgUnits.id, org.id);
      conditions.push(
        sql`exists (
          select 1 from ${employments}
          inner join ${orgUnits} on ${orgUnits.id} = ${employments.orgUnitId}
          where ${employments.tenantId} = ${tenantId}
            and ${employments.userId} = ${users.id}
            and ${employments.endAt} is null
            and ${orgCondition}
        )`,
      );
    }

    if (filters.roleId) {
      conditions.push(
        sql`exists (
          select 1 from ${roleAssignments}
          where ${roleAssignments.tenantId} = ${tenantId}
            and ${roleAssignments.roleId} = ${filters.roleId}
            and ${roleAssignments.subjectType} = 'user'
            and ${roleAssignments.subjectId} = ${users.id}
        )`,
      );
    }

    const where = and(...conditions);
    const [totalRow, rows] = await Promise.all([
      this.db.select({ value: count() }).from(users).where(where),
      this.db
        .select({
          id: users.id,
          username: users.username,
          name: users.name,
          phone: users.phone,
          email: users.email,
          employeeNo: users.employeeNo,
          status: users.status,
          isSuperAdmin: users.isSuperAdmin,
          isServiceAccount: users.isServiceAccount,
          mustChangePassword: users.mustChangePassword,
          lastLoginAt: users.lastLoginAt,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(where)
        .orderBy(desc(users.createdAt), asc(users.id))
        .limit(filters.pageSize)
        .offset((filters.page - 1) * filters.pageSize),
    ]);

    const ids = rows.map((row) => row.id);
    const employmentRows =
      ids.length === 0
        ? []
        : await this.db
            .select({
              employment: employments,
              orgName: orgUnits.name,
              orgCode: orgUnits.code,
              positionName: positions.name,
            })
            .from(employments)
            .leftJoin(orgUnits, eq(employments.orgUnitId, orgUnits.id))
            .leftJoin(positions, eq(employments.positionId, positions.id))
            .where(and(eq(employments.tenantId, tenantId), inArray(employments.userId, ids)))
            .orderBy(desc(employments.isPrimary), asc(employments.startAt));

    const byUser = new Map<string, UserSummary['employments']>();
    for (const row of employmentRows) {
      const list = byUser.get(row.employment.userId) ?? [];
      list.push({
        id: row.employment.id,
        orgUnitId: row.employment.orgUnitId,
        orgUnitName: row.orgName,
        orgUnitCode: row.orgCode,
        positionId: row.employment.positionId,
        positionName: row.positionName,
        gradeCode: row.employment.gradeCode,
        managerId: row.employment.managerId,
        isPrimary: row.employment.isPrimary,
        startAt: row.employment.startAt,
        endAt: row.employment.endAt,
      });
      byUser.set(row.employment.userId, list);
    }

    return {
      items: rows.map((row) => ({ ...row, employments: byUser.get(row.id) ?? [] })),
      total: Number(totalRow[0]?.value ?? 0),
    };
  }

  async getUserSummary(tenantId: string, userId: string): Promise<UserSummary | null> {
    const rows = await this.db
      .select({
        id: users.id,
        username: users.username,
        name: users.name,
        phone: users.phone,
        email: users.email,
        employeeNo: users.employeeNo,
        status: users.status,
        isSuperAdmin: users.isSuperAdmin,
        isServiceAccount: users.isServiceAccount,
        mustChangePassword: users.mustChangePassword,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
      .limit(1);
    const user = rows[0];
    if (!user) return null;
    const employmentRows = await this.db
      .select({
        employment: employments,
        orgName: orgUnits.name,
        orgCode: orgUnits.code,
        positionName: positions.name,
      })
      .from(employments)
      .leftJoin(orgUnits, eq(employments.orgUnitId, orgUnits.id))
      .leftJoin(positions, eq(employments.positionId, positions.id))
      .where(and(eq(employments.tenantId, tenantId), eq(employments.userId, userId)))
      .orderBy(desc(employments.isPrimary), asc(employments.startAt));
    return {
      ...user,
      employments: employmentRows.map((row) => ({
        id: row.employment.id,
        orgUnitId: row.employment.orgUnitId,
        orgUnitName: row.orgName,
        orgUnitCode: row.orgCode,
        positionId: row.employment.positionId,
        positionName: row.positionName,
        gradeCode: row.employment.gradeCode,
        managerId: row.employment.managerId,
        isPrimary: row.employment.isPrimary,
        startAt: row.employment.startAt,
        endAt: row.employment.endAt,
      })),
    };
  }

  async getActiveEmployments(tenantId: string, userId: string): Promise<EmploymentRow[]> {
    return this.db
      .select()
      .from(employments)
      .where(
        and(
          eq(employments.tenantId, tenantId),
          eq(employments.userId, userId),
          isNull(employments.endAt),
        ),
      )
      .orderBy(desc(employments.isPrimary), asc(employments.startAt));
  }

  async getPrimaryEmployment(
    tenantId: string,
    userId: string,
  ): Promise<{ employment: EmploymentRow; org: OrgUnitRow } | null> {
    const rows = await this.db
      .select({ employment: employments, org: orgUnits })
      .from(employments)
      .innerJoin(orgUnits, eq(employments.orgUnitId, orgUnits.id))
      .where(
        and(
          eq(employments.tenantId, tenantId),
          eq(employments.userId, userId),
          eq(employments.isPrimary, true),
          isNull(employments.endAt),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async getOrgAncestors(tenantId: string, org: OrgUnitRow): Promise<OrgUnitRow[]> {
    const rows = await this.db
      .select()
      .from(orgUnits)
      .where(and(eq(orgUnits.tenantId, tenantId), sql`${orgUnits.path} @> ${org.path}::ltree`))
      .orderBy(desc(orgUnits.depth));
    return rows;
  }

  async createUser(input: {
    tenantId: string;
    username: string;
    name: string;
    phone?: string;
    email?: string;
    employeeNo?: string;
    passwordHash: string;
    employments: EmploymentInput[];
    roleIds?: string[];
  }): Promise<UserRow> {
    return this.db.transaction(async (tx) => {
      const conflict = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.tenantId, input.tenantId), eq(users.username, input.username)))
        .limit(1);
      if (conflict.length > 0) {
        throw new AppException(ERROR_CODES.CONFLICT, '账号已存在', 409);
      }

      const rows = await tx
        .insert(users)
        .values({
          tenantId: input.tenantId,
          username: input.username,
          name: input.name,
          phone: input.phone ?? null,
          email: input.email ?? null,
          employeeNo: input.employeeNo ?? null,
          passwordHash: input.passwordHash,
          mustChangePassword: true,
        })
        .returning();
      const user = rows[0];
      if (!user) throw new Error('创建人员失败');

      for (const employment of input.employments) {
        await tx.insert(employments).values({
          tenantId: input.tenantId,
          userId: user.id,
          orgUnitId: employment.orgUnitId,
          positionId: employment.positionId ?? null,
          gradeCode: employment.gradeCode ?? null,
          managerId: employment.managerId ?? null,
          isPrimary: employment.isPrimary,
          startAt: employment.startAt ?? normalizeDate(undefined),
        });
      }

      if (input.roleIds && input.roleIds.length > 0) {
        await tx.insert(roleAssignments).values(
          input.roleIds.map((roleId) => ({
            tenantId: input.tenantId,
            roleId,
            subjectType: 'user',
            subjectId: user.id,
          })),
        );
      }

      return user;
    });
  }

  async updateUser(
    tenantId: string,
    userId: string,
    patch: UpdateUserInput,
  ): Promise<UserRow | null> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(users)
        .set({
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
          ...(patch.email !== undefined ? { email: patch.email } : {}),
          ...(patch.employeeNo !== undefined ? { employeeNo: patch.employeeNo } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
        .returning();
      if (patch.status === 'disabled') {
        await tx
          .update(userSessions)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(userSessions.tenantId, tenantId),
              eq(userSessions.userId, userId),
              isNull(userSessions.revokedAt),
            ),
          );
      }
      return rows[0] ?? null;
    });
  }

  async replaceEmployments(
    tenantId: string,
    userId: string,
    employmentsInput: EmploymentInput[],
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const today = normalizeDate(undefined);
      const active = await tx
        .select()
        .from(employments)
        .where(
          and(
            eq(employments.tenantId, tenantId),
            eq(employments.userId, userId),
            isNull(employments.endAt),
          ),
        );
      const activeById = new Map(active.map((row) => [row.id, row]));
      const desiredIds = new Set(
        employmentsInput.map((item) => item.id).filter((id): id is string => Boolean(id)),
      );

      for (const item of employmentsInput) {
        if (item.id && !activeById.has(item.id)) {
          throw new AppException(ERROR_CODES.VALIDATION_FAILED, '任职记录不存在或已结束', 400);
        }
      }

      for (const row of active) {
        if (!desiredIds.has(row.id)) {
          await tx
            .update(employments)
            .set({ endAt: today })
            .where(and(eq(employments.tenantId, tenantId), eq(employments.id, row.id)));
        }
      }

      await tx
        .update(employments)
        .set({ isPrimary: false })
        .where(
          and(
            eq(employments.tenantId, tenantId),
            eq(employments.userId, userId),
            isNull(employments.endAt),
          ),
        );

      for (const item of employmentsInput) {
        if (item.id) {
          await tx
            .update(employments)
            .set({
              orgUnitId: item.orgUnitId,
              positionId: item.positionId ?? null,
              gradeCode: item.gradeCode ?? null,
              managerId: item.managerId ?? null,
              isPrimary: item.isPrimary,
              startAt: item.startAt ?? activeById.get(item.id)?.startAt ?? today,
            })
            .where(and(eq(employments.tenantId, tenantId), eq(employments.id, item.id)));
        } else {
          await tx.insert(employments).values({
            tenantId,
            userId,
            orgUnitId: item.orgUnitId,
            positionId: item.positionId ?? null,
            gradeCode: item.gradeCode ?? null,
            managerId: item.managerId ?? null,
            isPrimary: item.isPrimary,
            startAt: item.startAt ?? today,
          });
        }
      }
    });
  }

  async resetPassword(
    tenantId: string,
    userId: string,
    passwordHash: string,
    preserveSessionId?: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(users)
      .set({ passwordHash, mustChangePassword: true, updatedAt: new Date() })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
      .returning({ id: users.id });
    if (rows.length === 0) return false;
    const conditions: SQL[] = [
      eq(userSessions.tenantId, tenantId),
      eq(userSessions.userId, userId),
    ];
    if (preserveSessionId) {
      conditions.push(sql`${userSessions.id} <> ${preserveSessionId}`);
    }
    await this.db
      .update(userSessions)
      .set({ revokedAt: new Date() })
      .where(and(...conditions));
    return true;
  }

  async createInvite(
    tenantId: string,
    createdBy: string,
    input: CreateInviteInput,
  ): Promise<typeof inviteTokens.$inferSelect> {
    const token = randomBytes(24).toString('hex');
    const rows = await this.db
      .insert(inviteTokens)
      .values({
        tenantId,
        token,
        orgUnitId: input.orgUnitId ?? null,
        positionId: input.positionId ?? null,
        roleIds: input.roleIds,
        maxUses: input.maxUses ?? null,
        expiresAt: new Date(Date.now() + input.expiresInHours * 60 * 60 * 1000),
        createdBy,
      })
      .returning();
    const invite = rows[0];
    if (!invite) throw new Error('创建邀请失败');
    return invite;
  }

  async getRolesByIds(
    tenantId: string,
    roleIds: readonly string[],
  ): Promise<Array<typeof roles.$inferSelect>> {
    if (roleIds.length === 0) return [];
    return this.db
      .select()
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), inArray(roles.id, [...roleIds])));
  }

  async offboard(input: {
    tenantId: string;
    targetUserId: string;
    actorUserId: string;
    transferToUserId?: string;
    revokeIdentities: boolean;
  }): Promise<{
    transferredTasks: number;
    transferredRecords: number;
    clearedUnits: string[];
  }> {
    return this.db.transaction(async (tx) => {
      const today = normalizeDate(undefined);
      await tx
        .update(users)
        .set({ status: 'disabled', updatedAt: new Date() })
        .where(and(eq(users.tenantId, input.tenantId), eq(users.id, input.targetUserId)));

      await tx
        .update(userSessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(userSessions.tenantId, input.tenantId),
            eq(userSessions.userId, input.targetUserId),
            isNull(userSessions.revokedAt),
          ),
        );

      if (input.revokeIdentities) {
        await tx
          .update(userIdentities)
          .set({ status: 'revoked', revokedAt: new Date() })
          .where(
            and(
              eq(userIdentities.tenantId, input.tenantId),
              eq(userIdentities.userId, input.targetUserId),
              eq(userIdentities.status, 'active'),
            ),
          );
      }

      await tx
        .update(employments)
        .set({ endAt: today })
        .where(
          and(
            eq(employments.tenantId, input.tenantId),
            eq(employments.userId, input.targetUserId),
            isNull(employments.endAt),
          ),
        );

      let transferredTasks = 0;
      let transferredRecords = 0;
      if (input.transferToUserId) {
        const tasks = await tx
          .select()
          .from(flowTasks)
          .where(
            and(
              eq(flowTasks.tenantId, input.tenantId),
              eq(flowTasks.assigneeId, input.targetUserId),
              eq(flowTasks.status, 'pending'),
            ),
          );
        if (tasks.length > 0) {
          await tx
            .update(flowTasks)
            .set({ assigneeId: input.transferToUserId })
            .where(
              and(
                eq(flowTasks.tenantId, input.tenantId),
                inArray(
                  flowTasks.id,
                  tasks.map((task) => task.id),
                ),
              ),
            );
          await tx.insert(flowLogs).values(
            tasks.map((task) => ({
              tenantId: input.tenantId,
              instanceId: task.instanceId,
              nodeId: task.nodeId,
              taskId: task.id,
              actorId: input.actorUserId,
              action: 'transfer',
              comment: '离职办理自动转交',
              payload: {
                fromUserId: input.targetUserId,
                toUserId: input.transferToUserId,
                reason: 'offboard',
              },
            })),
          );
          transferredTasks = tasks.length;
        }

        const recordRows = await tx
          .update(records)
          .set({
            ownerUserId: input.transferToUserId,
            updatedBy: input.actorUserId,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(records.tenantId, input.tenantId),
              eq(records.ownerUserId, input.targetUserId),
              eq(records.flowStatus, 'running'),
              isNull(records.deletedAt),
            ),
          )
          .returning({ id: records.id });
        transferredRecords = recordRows.length;
      }

      const units = await tx
        .select({ id: orgUnits.id, name: orgUnits.name })
        .from(orgUnits)
        .where(
          and(eq(orgUnits.tenantId, input.tenantId), eq(orgUnits.leaderId, input.targetUserId)),
        );
      if (units.length > 0) {
        await tx
          .update(orgUnits)
          .set({ leaderId: null, updatedAt: new Date() })
          .where(
            and(eq(orgUnits.tenantId, input.tenantId), eq(orgUnits.leaderId, input.targetUserId)),
          );
        await tx.insert(notifications).values({
          tenantId: input.tenantId,
          userId: input.actorUserId,
          category: 'guide',
          title: '离职人员仍挂靠组织负责人，请及时重设',
          cardJson: {
            type: 'org.leader_reset',
            priority: 'high',
            userId: input.targetUserId,
            orgUnits: units,
          },
        });
      }

      return {
        transferredTasks,
        transferredRecords,
        clearedUnits: units.map((unit) => unit.name),
      };
    });
  }

  async findOrgCodes(tenantId: string, codes: readonly string[]): Promise<Map<string, OrgUnitRow>> {
    if (codes.length === 0) return new Map();
    const rows = await this.db
      .select()
      .from(orgUnits)
      .where(and(eq(orgUnits.tenantId, tenantId), inArray(orgUnits.code, [...codes])));
    return new Map(rows.map((row) => [row.code, row]));
  }

  async findPositionCodes(
    tenantId: string,
    codes: readonly string[],
  ): Promise<Map<string, PositionRow>> {
    if (codes.length === 0) return new Map();
    const rows = await this.db
      .select()
      .from(positions)
      .where(and(eq(positions.tenantId, tenantId), inArray(positions.code, [...codes])));
    return new Map(rows.map((row) => [row.code, row]));
  }

  async validateImportRows(
    tenantId: string,
    rows: ImportRowInput[],
  ): Promise<Array<{ rowNo: number; username: string; valid: boolean; errors: string[] }>> {
    const orgCodes = [...new Set(rows.map((row) => row.orgCode))];
    const positionCodes = [
      ...new Set(rows.flatMap((row) => (row.positionCode ? [row.positionCode] : []))),
    ];
    const managerUsernames = [
      ...new Set(rows.flatMap((row) => (row.managerUsername ? [row.managerUsername] : []))),
    ];
    const [orgMap, positionMap, existingUsers, managers] = await Promise.all([
      this.findOrgCodes(tenantId, orgCodes),
      this.findPositionCodes(tenantId, positionCodes),
      this.db
        .select({ username: users.username })
        .from(users)
        .where(
          and(
            eq(users.tenantId, tenantId),
            inArray(users.username, [...new Set(rows.map((row) => row.username))]),
          ),
        ),
      managerUsernames.length === 0
        ? Promise.resolve([])
        : this.db
            .select({ username: users.username })
            .from(users)
            .where(and(eq(users.tenantId, tenantId), inArray(users.username, managerUsernames))),
    ]);
    const occupied = new Set(existingUsers.map((row) => row.username));
    const managerSet = new Set([
      ...managers.map((row) => row.username),
      ...rows.map((row) => row.username),
    ]);
    const primaryCounts = new Map<string, number>();
    for (const row of rows) {
      if (row.isPrimary)
        primaryCounts.set(row.username, (primaryCounts.get(row.username) ?? 0) + 1);
    }

    return rows
      .map((row, index) => {
        const errors: string[] = [];
        if (!/^[A-Za-z][A-Za-z0-9_.-]{2,63}$/.test(row.username)) {
          errors.push('账号格式不正确');
        }
        if (!row.name.trim()) errors.push('姓名不能为空');
        if (!orgMap.has(row.orgCode)) errors.push(`组织编码不存在：${row.orgCode}`);
        if (row.positionCode && !positionMap.has(row.positionCode)) {
          errors.push(`岗位编码不存在：${row.positionCode}`);
        }
        if (
          row.managerUsername &&
          !managerSet.has(row.managerUsername) &&
          !occupied.has(row.managerUsername)
        ) {
          errors.push(`直属上级账号不存在：${row.managerUsername}`);
        }
        if (occupied.has(row.username)) errors.push(`账号已存在：${row.username}`);
        if (row.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email))
          errors.push('邮箱格式不正确');
        if (row.startAt && !/^\d{4}-\d{2}-\d{2}$/.test(row.startAt))
          errors.push('入职日期格式不正确');
        return { rowNo: index + 2, username: row.username, valid: errors.length === 0, errors };
      })
      .map((row) => {
        if ((primaryCounts.get(row.username) ?? 0) !== 1) {
          return {
            ...row,
            valid: false,
            errors: [...row.errors, `主职记录数量必须为 1：${row.username}`],
          };
        }
        return row;
      });
  }

  async commitImport(input: {
    tenantId: string;
    rows: ImportRowInput[];
    passwordHash: string;
    actorUserId: string;
  }): Promise<{ users: number; employments: number }> {
    return this.db.transaction(async (tx) => {
      const orgMap = new Map(
        (
          await tx
            .select()
            .from(orgUnits)
            .where(
              and(
                eq(orgUnits.tenantId, input.tenantId),
                inArray(orgUnits.code, [...new Set(input.rows.map((row) => row.orgCode))]),
              ),
            )
        ).map((row) => [row.code, row]),
      );
      const positionMap = new Map(
        (
          await tx
            .select()
            .from(positions)
            .where(
              and(
                eq(positions.tenantId, input.tenantId),
                inArray(positions.code, [
                  ...new Set(
                    input.rows.flatMap((row) => (row.positionCode ? [row.positionCode] : [])),
                  ),
                ]),
              ),
            )
        ).map((row) => [row.code, row]),
      );
      const userMap = new Map(
        (
          await tx
            .select({ id: users.id, username: users.username })
            .from(users)
            .where(
              and(
                eq(users.tenantId, input.tenantId),
                inArray(users.username, [...new Set(input.rows.map((row) => row.username))]),
              ),
            )
        ).map((row) => [row.username, row.id]),
      );

      const grouped = new Map<string, ImportRowInput[]>();
      for (const row of input.rows) {
        const list = grouped.get(row.username) ?? [];
        list.push(row);
        grouped.set(row.username, list);
      }

      let createdUsers = 0;
      let createdEmployments = 0;
      const created: Array<{ username: string; userId: string; group: ImportRowInput[] }> = [];

      for (const [username, group] of grouped) {
        if (userMap.has(username)) {
          throw new AppException(ERROR_CODES.CONFLICT, `账号已存在：${username}`, 409);
        }
        const first = group[0];
        if (!first) continue;
        const org = orgMap.get(first.orgCode);
        if (!org)
          throw new AppException(ERROR_CODES.NOT_FOUND, `组织编码不存在：${first.orgCode}`, 400);
        const rows = await tx
          .insert(users)
          .values({
            tenantId: input.tenantId,
            username: first.username,
            name: first.name,
            phone: first.phone ?? null,
            email: first.email ?? null,
            employeeNo: first.employeeNo ?? null,
            passwordHash: input.passwordHash,
            mustChangePassword: true,
          })
          .returning({ id: users.id });
        const user = rows[0];
        if (!user) throw new Error('导入人员失败');
        userMap.set(username, user.id);
        created.push({ username, userId: user.id, group });
        createdUsers += 1;
      }

      for (const item of created) {
        for (const row of item.group) {
          const rowOrg = orgMap.get(row.orgCode);
          if (!rowOrg)
            throw new AppException(ERROR_CODES.NOT_FOUND, `组织编码不存在：${row.orgCode}`, 400);
          const position = row.positionCode ? positionMap.get(row.positionCode) : undefined;
          if (row.positionCode && !position) {
            throw new AppException(
              ERROR_CODES.NOT_FOUND,
              `岗位编码不存在：${row.positionCode}`,
              400,
            );
          }
          await tx.insert(employments).values({
            tenantId: input.tenantId,
            userId: item.userId,
            orgUnitId: rowOrg.id,
            positionId: position?.id ?? null,
            managerId: row.managerUsername ? (userMap.get(row.managerUsername) ?? null) : null,
            isPrimary: row.isPrimary,
            startAt: row.startAt ?? normalizeDate(undefined),
          });
          createdEmployments += 1;
        }
      }

      return { users: createdUsers, employments: createdEmployments };
    });
  }

  async setOrgLeader(tenantId: string, orgId: string, leaderId: string | null): Promise<boolean> {
    const rows = await this.db
      .update(orgUnits)
      .set({ leaderId, updatedAt: new Date() })
      .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, orgId)))
      .returning({ id: orgUnits.id });
    return rows.length > 0;
  }

  async createOrgUnit(input: {
    tenantId: string;
    id: string;
    parent: OrgUnitRow | null;
    typeCode: string;
    name: string;
    code: string;
    leaderId?: string | null;
    sort?: number;
    extra?: Record<string, unknown>;
  }): Promise<OrgUnitRow> {
    const path = buildOrgPath(input.parent?.path ?? null, input.id);
    const rows = await this.db
      .insert(orgUnits)
      .values({
        id: input.id,
        tenantId: input.tenantId,
        parentId: input.parent?.id ?? null,
        typeCode: input.typeCode,
        name: input.name,
        code: input.code,
        leaderId: input.leaderId ?? null,
        path,
        depth: input.parent ? input.parent.depth + 1 : 0,
        sort: input.sort ?? 0,
        extra: input.extra ?? {},
      })
      .returning();
    const unit = rows[0];
    if (!unit) throw new Error('创建组织节点失败');
    return unit;
  }

  async updateOrgUnit(
    tenantId: string,
    id: string,
    patch: { name?: string; leaderId?: string | null; sort?: number },
  ): Promise<OrgUnitRow | null> {
    const rows = await this.db
      .update(orgUnits)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, id)))
      .returning();
    return rows[0] ?? null;
  }

  async moveOrgUnit(
    tenantId: string,
    unit: OrgUnitRow,
    newParent: OrgUnitRow | null,
  ): Promise<OrgUnitRow> {
    return this.db.transaction(async (tx) => {
      const newPrefix = newParent
        ? `${newParent.path}.${orgPathSegment(unit.id)}`
        : orgPathSegment(unit.id);
      const depthDelta = (newParent ? newParent.depth + 1 : 0) - unit.depth;
      await tx.execute(sql`
        update ${orgUnits}
        set path = ${newPrefix}::ltree || subpath(${orgUnits.path}, nlevel(${unit.path}::ltree)),
            depth = ${orgUnits.depth} + ${depthDelta},
            updated_at = now()
        where ${orgUnits.tenantId} = ${tenantId}
          and ${orgUnits.path} <@ ${unit.path}::ltree
      `);
      const rows = await tx
        .update(orgUnits)
        .set({ parentId: newParent?.id ?? null, updatedAt: new Date() })
        .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, unit.id)))
        .returning();
      const updated = rows[0];
      if (!updated) throw new Error('移动组织节点失败');
      return updated;
    });
  }

  async archiveOrgUnit(tenantId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .update(orgUnits)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, id)))
      .returning({ id: orgUnits.id });
    return rows.length > 0;
  }

  async countActiveChildren(tenantId: string, id: string): Promise<number> {
    const rows = await this.db
      .select({ value: count() })
      .from(orgUnits)
      .where(
        and(
          eq(orgUnits.tenantId, tenantId),
          eq(orgUnits.parentId, id),
          eq(orgUnits.status, 'active'),
        ),
      );
    return Number(rows[0]?.value ?? 0);
  }

  async countActiveEmployments(tenantId: string, orgId: string): Promise<number> {
    const rows = await this.db
      .select({ value: count() })
      .from(employments)
      .where(
        and(
          eq(employments.tenantId, tenantId),
          eq(employments.orgUnitId, orgId),
          isNull(employments.endAt),
        ),
      );
    return Number(rows[0]?.value ?? 0);
  }

  /** 一次聚合出每个组织的在职人数，供组织树展示。 */
  async countActiveEmploymentsByUnit(tenantId: string): Promise<Map<string, number>> {
    const rows = await this.db
      .select({ orgUnitId: employments.orgUnitId, value: count() })
      .from(employments)
      .where(and(eq(employments.tenantId, tenantId), isNull(employments.endAt)))
      .groupBy(employments.orgUnitId);
    const result = new Map<string, number>();
    for (const row of rows) {
      if (row.orgUnitId) result.set(String(row.orgUnitId), Number(row.value));
    }
    return result;
  }

  /** 批量取人员姓名，用于把 leaderId 渲染成负责人姓名。 */
  async listUserNamesByIds(tenantId: string, ids: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (!ids.length) return result;
    const rows = await this.db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.tenantId, tenantId), inArray(users.id, ids)));
    for (const row of rows) {
      if (row.name) result.set(String(row.id), String(row.name));
    }
    return result;
  }
}
