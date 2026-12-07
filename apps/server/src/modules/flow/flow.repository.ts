import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import type { TenantTx } from '../../common/db/tenant-context';
import {
  flowDefs,
  flowDelegations,
  flowInstances,
  flowLogs,
  flowTasks,
} from '../../common/db/schema/flow';
import { records } from '../../common/db/schema/meta';
import { users } from '../../common/db/schema/auth';
import { employments, orgUnits, positions } from '../../common/db/schema/org';
import { roleAssignments, roles } from '../../common/db/schema/iam';

export interface ActiveEmploymentRow {
  userId: string;
  orgUnitId: string;
  orgPath: string;
  positionId: string | null;
  gradeCode: string | null;
  managerId: string | null;
  isPrimary: boolean;
}

@Injectable()
export class FlowRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async listDefinitions(tenantId: string, includeArchived: boolean) {
    const conditions = [eq(flowDefs.tenantId, tenantId)];
    if (!includeArchived) conditions.push(eq(flowDefs.status, 'published'));
    const rows = await this.db
      .select()
      .from(flowDefs)
      .where(and(...conditions))
      .orderBy(asc(flowDefs.code), desc(flowDefs.version));
    const latest = new Map<string, (typeof rows)[number]>();
    for (const row of rows) if (!latest.has(row.code)) latest.set(row.code, row);
    return [...latest.values()];
  }

  async findDefinition(tenantId: string, code: string, version?: number) {
    const conditions = [eq(flowDefs.tenantId, tenantId), eq(flowDefs.code, code)];
    if (version !== undefined) {
      conditions.push(eq(flowDefs.version, version));
    } else {
      conditions.push(eq(flowDefs.status, 'published'));
    }
    const rows = await this.db
      .select()
      .from(flowDefs)
      .where(and(...conditions))
      .orderBy(desc(flowDefs.version))
      .limit(1);
    return rows[0] ?? null;
  }

  async findInstance(tenantId: string, id: string) {
    const rows = await this.db
      .select()
      .from(flowInstances)
      .where(and(eq(flowInstances.tenantId, tenantId), eq(flowInstances.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async lockInstance(tx: TenantTx, tenantId: string, id: string) {
    const rows = await tx
      .select()
      .from(flowInstances)
      .where(and(eq(flowInstances.tenantId, tenantId), eq(flowInstances.id, id)))
      .limit(1)
      .for('update');
    return rows[0] ?? null;
  }

  async lockTask(tx: TenantTx, tenantId: string, id: string) {
    const rows = await tx
      .select()
      .from(flowTasks)
      .where(and(eq(flowTasks.tenantId, tenantId), eq(flowTasks.id, id)))
      .limit(1)
      .for('update');
    return rows[0] ?? null;
  }

  async findTask(tenantId: string, id: string) {
    const rows = await this.db
      .select()
      .from(flowTasks)
      .where(and(eq(flowTasks.tenantId, tenantId), eq(flowTasks.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listInstanceTasks(tenantId: string, instanceId: string) {
    return this.db
      .select()
      .from(flowTasks)
      .where(and(eq(flowTasks.tenantId, tenantId), eq(flowTasks.instanceId, instanceId)))
      .orderBy(asc(flowTasks.createdAt), asc(flowTasks.seq));
  }

  async listInstanceLogs(tenantId: string, instanceId: string) {
    return this.db
      .select()
      .from(flowLogs)
      .where(and(eq(flowLogs.tenantId, tenantId), eq(flowLogs.instanceId, instanceId)))
      .orderBy(asc(flowLogs.createdAt));
  }

  async listTasks(
    tenantId: string,
    userId: string,
    query: {
      tab: 'pending' | 'done' | 'started' | 'cc';
      objectCode?: string;
      q?: string;
      page: number;
      pageSize: number;
    },
  ) {
    const offset = (query.page - 1) * query.pageSize;
    if (query.tab === 'started') {
      const conditions = [
        eq(flowInstances.tenantId, tenantId),
        eq(flowInstances.startedBy, userId),
      ];
      if (query.objectCode) conditions.push(eq(flowInstances.objectCode, query.objectCode));
      if (query.q) {
        conditions.push(
          sql`(${records.title} ilike ${`%${query.q}%`} OR ${records.serialNo} ilike ${`%${query.q}%`} OR ${flowInstances.flowCode} ilike ${`%${query.q}%`})`,
        );
      }
      const [rows, total] = await Promise.all([
        this.db
          .select({
            instance: flowInstances,
            recordTitle: records.title,
            recordSerialNo: records.serialNo,
          })
          .from(flowInstances)
          .innerJoin(records, eq(records.id, flowInstances.recordId))
          .where(and(...conditions))
          .orderBy(desc(flowInstances.startedAt))
          .limit(query.pageSize)
          .offset(offset),
        this.db
          .select({ value: sql<number>`count(*)::int` })
          .from(flowInstances)
          .innerJoin(records, eq(records.id, flowInstances.recordId))
          .where(and(...conditions)),
      ]);
      return { tab: query.tab, items: rows, total: total[0]?.value ?? 0 };
    }

    const conditions = [eq(flowTasks.tenantId, tenantId), eq(flowTasks.assigneeId, userId)];
    if (query.tab === 'pending') {
      conditions.push(eq(flowTasks.status, 'pending'));
      conditions.push(inArray(flowTasks.taskType, ['approve', 'handle']));
    } else if (query.tab === 'done') {
      conditions.push(inArray(flowTasks.status, ['done', 'transferred', 'skipped']));
      conditions.push(inArray(flowTasks.taskType, ['approve', 'handle']));
    } else {
      conditions.push(eq(flowTasks.taskType, 'cc'));
    }
    if (query.objectCode) conditions.push(eq(flowInstances.objectCode, query.objectCode));
    if (query.q) {
      conditions.push(
        sql`(${records.title} ilike ${`%${query.q}%`} OR ${records.serialNo} ilike ${`%${query.q}%`} OR ${flowTasks.nodeName} ilike ${`%${query.q}%`})`,
      );
    }
    const [rows, total] = await Promise.all([
      this.db
        .select({
          task: flowTasks,
          instance: flowInstances,
          recordTitle: records.title,
          recordSerialNo: records.serialNo,
        })
        .from(flowTasks)
        .innerJoin(flowInstances, eq(flowInstances.id, flowTasks.instanceId))
        .innerJoin(records, eq(records.id, flowTasks.recordId))
        .where(and(...conditions))
        .orderBy(desc(flowTasks.createdAt))
        .limit(query.pageSize)
        .offset(offset),
      this.db
        .select({ value: sql<number>`count(*)::int` })
        .from(flowTasks)
        .innerJoin(flowInstances, eq(flowInstances.id, flowTasks.instanceId))
        .innerJoin(records, eq(records.id, flowTasks.recordId))
        .where(and(...conditions)),
    ]);
    return { tab: query.tab, items: rows, total: total[0]?.value ?? 0 };
  }

  async listNodeTasks(tx: TenantTx, tenantId: string, instanceId: string, nodeId: string) {
    return tx
      .select()
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          eq(flowTasks.instanceId, instanceId),
          eq(flowTasks.nodeId, nodeId),
        ),
      )
      .orderBy(asc(flowTasks.seq), asc(flowTasks.createdAt));
  }

  async listTaskRows(tx: TenantTx, tenantId: string, instanceId: string) {
    return tx
      .select()
      .from(flowTasks)
      .where(and(eq(flowTasks.tenantId, tenantId), eq(flowTasks.instanceId, instanceId)))
      .orderBy(asc(flowTasks.createdAt));
  }

  async insertTask(tx: TenantTx, value: typeof flowTasks.$inferInsert) {
    const [row] = await tx.insert(flowTasks).values(value).returning();
    return row;
  }

  async insertTasks(tx: TenantTx, values: Array<typeof flowTasks.$inferInsert>) {
    if (values.length === 0) return [];
    return tx.insert(flowTasks).values(values).returning();
  }

  async insertLog(tx: TenantTx, value: typeof flowLogs.$inferInsert) {
    const [row] = await tx.insert(flowLogs).values(value).returning();
    return row;
  }

  async updateInstance(
    tx: TenantTx,
    tenantId: string,
    id: string,
    patch: Partial<typeof flowInstances.$inferInsert>,
  ) {
    const [row] = await tx
      .update(flowInstances)
      .set(patch)
      .where(and(eq(flowInstances.tenantId, tenantId), eq(flowInstances.id, id)))
      .returning();
    return row ?? null;
  }

  async updateRecordFlow(
    tx: TenantTx,
    tenantId: string,
    recordId: string,
    patch: { flowStatus?: string; flowInstanceId?: string | null; status?: string },
  ) {
    await tx
      .update(records)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(records.tenantId, tenantId), eq(records.id, recordId)));
  }

  async findRecord(tenantId: string, recordId: string) {
    const rows = await this.db
      .select()
      .from(records)
      .where(
        and(eq(records.tenantId, tenantId), eq(records.id, recordId), isNull(records.deletedAt)),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async lockRecord(tx: TenantTx, tenantId: string, recordId: string) {
    const rows = await tx
      .select()
      .from(records)
      .where(
        and(eq(records.tenantId, tenantId), eq(records.id, recordId), isNull(records.deletedAt)),
      )
      .limit(1)
      .for('update');
    return rows[0] ?? null;
  }

  async findActiveUsers(tenantId: string, userIds: readonly string[]) {
    if (userIds.length === 0) return [];
    return this.db
      .select({ id: users.id, name: users.name, username: users.username })
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.status, 'active'),
          inArray(users.id, [...userIds]),
        ),
      );
  }

  async listActiveEmployments(tenantId: string): Promise<ActiveEmploymentRow[]> {
    const rows = await this.db
      .select({
        userId: employments.userId,
        orgUnitId: employments.orgUnitId,
        orgPath: orgUnits.path,
        positionId: employments.positionId,
        gradeCode: employments.gradeCode,
        managerId: employments.managerId,
        isPrimary: employments.isPrimary,
      })
      .from(employments)
      .innerJoin(orgUnits, eq(orgUnits.id, employments.orgUnitId))
      .innerJoin(users, eq(users.id, employments.userId))
      .where(
        and(
          eq(employments.tenantId, tenantId),
          eq(users.status, 'active'),
          isNull(employments.endAt),
        ),
      );
    return rows.map((row) => ({ ...row, orgPath: String(row.orgPath) }));
  }

  async listOrgUnits(tenantId: string) {
    return this.db
      .select({
        id: orgUnits.id,
        parentId: orgUnits.parentId,
        typeCode: orgUnits.typeCode,
        name: orgUnits.name,
        code: orgUnits.code,
        leaderId: orgUnits.leaderId,
        path: orgUnits.path,
        status: orgUnits.status,
      })
      .from(orgUnits)
      .where(eq(orgUnits.tenantId, tenantId));
  }

  async findRoleIdsByCodes(tenantId: string, roleCodes: readonly string[]) {
    if (roleCodes.length === 0) return [];
    const rows = await this.db
      .select({ id: roles.id })
      .from(roles)
      .where(
        and(
          eq(roles.tenantId, tenantId),
          eq(roles.status, 'active'),
          inArray(roles.code, [...roleCodes]),
        ),
      );
    return rows.map((row) => row.id);
  }

  async listRoleAssignments(tenantId: string, roleIds: readonly string[]) {
    if (roleIds.length === 0) return [];
    return this.db
      .select()
      .from(roleAssignments)
      .where(
        and(eq(roleAssignments.tenantId, tenantId), inArray(roleAssignments.roleId, [...roleIds])),
      );
  }

  async listConfigAdminRoleIds(tenantId: string) {
    const rows = await this.db
      .select({ id: roles.id })
      .from(roles)
      .where(
        and(
          eq(roles.tenantId, tenantId),
          eq(roles.status, 'active'),
          eq(roles.isConfigAdmin, true),
        ),
      );
    return rows.map((row) => row.id);
  }

  async listPositionUsers(tenantId: string, positionIds: readonly string[]) {
    if (positionIds.length === 0) return [];
    const rows = await this.db
      .select({ id: positions.id })
      .from(positions)
      .where(and(eq(positions.tenantId, tenantId), inArray(positions.id, [...positionIds])));
    const valid = new Set(rows.map((row) => row.id));
    const employmentsRows = await this.listActiveEmployments(tenantId);
    return employmentsRows
      .filter((row) => row.positionId && valid.has(row.positionId))
      .map((row) => row.userId);
  }

  async listDelegations(tenantId: string, fromUserId: string | null, includeDisabled: boolean) {
    const conditions = [eq(flowDelegations.tenantId, tenantId)];
    if (fromUserId) conditions.push(eq(flowDelegations.fromUserId, fromUserId));
    if (!includeDisabled) conditions.push(eq(flowDelegations.enabled, true));
    return this.db
      .select()
      .from(flowDelegations)
      .where(and(...conditions))
      .orderBy(desc(flowDelegations.startAt));
  }

  async findActiveDelegation(tenantId: string, fromUserId: string, flowCode: string, now: Date) {
    const rows = await this.db
      .select()
      .from(flowDelegations)
      .where(
        and(
          eq(flowDelegations.tenantId, tenantId),
          eq(flowDelegations.fromUserId, fromUserId),
          eq(flowDelegations.enabled, true),
          lte(flowDelegations.startAt, now),
          gte(flowDelegations.endAt, now),
          sql`(cardinality(${flowDelegations.flowCodes}) = 0 OR ${flowCode} = ANY(${flowDelegations.flowCodes}))`,
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async findDelegation(tenantId: string, id: string) {
    const rows = await this.db
      .select()
      .from(flowDelegations)
      .where(and(eq(flowDelegations.tenantId, tenantId), eq(flowDelegations.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async createDelegation(tx: TenantTx, value: typeof flowDelegations.$inferInsert) {
    const [row] = await tx.insert(flowDelegations).values(value).returning();
    return row;
  }

  async deleteDelegation(tx: TenantTx, tenantId: string, id: string) {
    await tx
      .delete(flowDelegations)
      .where(and(eq(flowDelegations.tenantId, tenantId), eq(flowDelegations.id, id)));
  }

  async findLastUrge(tenantId: string, instanceId: string) {
    const rows = await this.db
      .select({ createdAt: flowLogs.createdAt })
      .from(flowLogs)
      .where(
        and(
          eq(flowLogs.tenantId, tenantId),
          eq(flowLogs.instanceId, instanceId),
          eq(flowLogs.action, 'urge'),
        ),
      )
      .orderBy(desc(flowLogs.createdAt))
      .limit(1);
    return rows[0]?.createdAt ?? null;
  }

  async listDueTasks(tenantId: string, now: Date, limit: number) {
    return this.db
      .select()
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          eq(flowTasks.status, 'pending'),
          lte(flowTasks.dueAt, now),
        ),
      )
      .orderBy(asc(flowTasks.dueAt))
      .limit(limit);
  }

  async countPendingTasks(tenantId: string, instanceId: string) {
    const rows = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          eq(flowTasks.instanceId, instanceId),
          eq(flowTasks.status, 'pending'),
        ),
      );
    return rows[0]?.value ?? 0;
  }

  async hasTaskForRecord(tenantId: string, recordId: string, userId: string) {
    const rows = await this.db
      .select({ id: flowTasks.id })
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          eq(flowTasks.recordId, recordId),
          eq(flowTasks.assigneeId, userId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }
}
