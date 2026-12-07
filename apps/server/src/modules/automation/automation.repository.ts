import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import {
  automationRuns,
  automations,
  domainEvents,
  notifications,
} from '../../common/db/schema/automation';
import { employments, orgUnits } from '../../common/db/schema/org';
import { roleAssignments, roles } from '../../common/db/schema/iam';
import { tenants } from '../../common/db/schema/system';
import { users } from '../../common/db/schema/auth';
import { records } from '../../common/db/schema/meta';

export type AutomationRow = typeof automations.$inferSelect;
export type AutomationRunRow = typeof automationRuns.$inferSelect;
export type DomainEventRow = typeof domainEvents.$inferSelect;
export type RecordRow = typeof records.$inferSelect;

export interface CreateRunInput {
  tenantId: string;
  automationId: string;
  idempotencyKey: string;
  eventId?: string;
  inputJson: Record<string, unknown>;
}

@Injectable()
export class AutomationRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async listAutomations(tenantId: string): Promise<AutomationRow[]> {
    return this.db
      .select()
      .from(automations)
      .where(eq(automations.tenantId, tenantId))
      .orderBy(asc(automations.code));
  }

  async findAutomationById(tenantId: string, id: string): Promise<AutomationRow | null> {
    const rows = await this.db
      .select()
      .from(automations)
      .where(and(eq(automations.tenantId, tenantId), eq(automations.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async findAutomationByCode(tenantId: string, code: string): Promise<AutomationRow | null> {
    const rows = await this.db
      .select()
      .from(automations)
      .where(and(eq(automations.tenantId, tenantId), eq(automations.code, code)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listEnabledByTrigger(tenantId: string, triggerType: string): Promise<AutomationRow[]> {
    return this.db
      .select()
      .from(automations)
      .where(
        and(
          eq(automations.tenantId, tenantId),
          eq(automations.triggerType, triggerType),
          eq(automations.enabled, true),
        ),
      )
      .orderBy(asc(automations.code));
  }

  async listEnabledSchedules(tenantId: string): Promise<AutomationRow[]> {
    return this.listEnabledByTrigger(tenantId, 'schedule');
  }

  async listRuns(tenantId: string, automationId: string, limit = 50): Promise<AutomationRunRow[]> {
    return this.db
      .select()
      .from(automationRuns)
      .where(
        and(eq(automationRuns.tenantId, tenantId), eq(automationRuns.automationId, automationId)),
      )
      .orderBy(desc(automationRuns.startedAt))
      .limit(limit);
  }

  async findRun(tenantId: string, runId: string): Promise<AutomationRunRow | null> {
    const rows = await this.db
      .select()
      .from(automationRuns)
      .where(and(eq(automationRuns.tenantId, tenantId), eq(automationRuns.id, runId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async insertRun(input: CreateRunInput): Promise<AutomationRunRow | null> {
    const [row] = await this.db
      .insert(automationRuns)
      .values({
        tenantId: input.tenantId,
        automationId: input.automationId,
        idempotencyKey: input.idempotencyKey,
        eventId: input.eventId ?? null,
        status: 'running',
        inputJson: input.inputJson,
      })
      .onConflictDoNothing({
        target: [
          automationRuns.tenantId,
          automationRuns.automationId,
          automationRuns.idempotencyKey,
        ],
      })
      .returning();
    return row ?? null;
  }

  /** 只有仍为 failed 的执行才能被抢占重试，避免并发重试重复执行动作。 */
  async claimRunForRetry(tenantId: string, runId: string): Promise<boolean> {
    const rows = await this.db
      .update(automationRuns)
      .set({ status: 'running', errorMessage: null, finishedAt: null, outputJson: null })
      .where(
        and(
          eq(automationRuns.tenantId, tenantId),
          eq(automationRuns.id, runId),
          eq(automationRuns.status, 'failed'),
        ),
      )
      .returning({ id: automationRuns.id });
    return rows.length > 0;
  }

  async updateRun(
    tenantId: string,
    runId: string,
    patch: Partial<Pick<AutomationRunRow, 'status' | 'outputJson' | 'errorMessage' | 'finishedAt'>>,
  ): Promise<void> {
    await this.db
      .update(automationRuns)
      .set(patch)
      .where(and(eq(automationRuns.tenantId, tenantId), eq(automationRuns.id, runId)));
  }

  async findEvent(eventId: string): Promise<DomainEventRow | null> {
    const rows = await this.db
      .select()
      .from(domainEvents)
      .where(eq(domainEvents.id, eventId))
      .limit(1);
    return rows[0] ?? null;
  }

  async listPendingEvents(limit: number): Promise<DomainEventRow[]> {
    return this.db
      .select()
      .from(domainEvents)
      .where(isNull(domainEvents.dispatchedAt))
      .orderBy(asc(domainEvents.createdAt))
      .limit(limit);
  }

  async markDispatched(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db
      .update(domainEvents)
      .set({ dispatchedAt: new Date() })
      .where(inArray(domainEvents.id, ids));
  }

  async insertEvent(input: {
    tenantId: string;
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    payload: Record<string, unknown>;
    depth?: number;
  }): Promise<string> {
    const [row] = await this.db
      .insert(domainEvents)
      .values({
        tenantId: input.tenantId,
        eventType: input.eventType,
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        payload: input.payload,
        depth: input.depth ?? 0,
      })
      .returning({ id: domainEvents.id });
    if (!row) throw new Error('发件箱事件写入失败');
    return row.id;
  }

  async listScheduleEventRecordIds(
    tenantId: string,
    automationId: string,
    scheduledMinute: string,
  ): Promise<Array<string | null>> {
    const rows = await this.db
      .select({ recordId: sql<string | null>`${domainEvents.payload} ->> 'recordId'` })
      .from(domainEvents)
      .where(
        and(
          eq(domainEvents.tenantId, tenantId),
          eq(domainEvents.eventType, 'automation.schedule'),
          sql`${domainEvents.payload} ->> 'automationId' = ${automationId}`,
          sql`${domainEvents.payload} ->> 'scheduledMinute' = ${scheduledMinute}`,
        ),
      );
    return rows.map((row) => row.recordId);
  }

  async listTenants(): Promise<Array<{ id: string; timezone: string }>> {
    return this.db
      .select({ id: tenants.id, timezone: tenants.timezone })
      .from(tenants)
      .where(eq(tenants.status, 'active'));
  }

  async loadTenant(tenantId: string): Promise<typeof tenants.$inferSelect | null> {
    const rows = await this.db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return rows[0] ?? null;
  }

  async loadSystemUser(tenantId: string): Promise<typeof users.$inferSelect | null> {
    const superAdmins = await this.db
      .select()
      .from(users)
      .where(
        and(eq(users.tenantId, tenantId), eq(users.isSuperAdmin, true), eq(users.status, 'active')),
      )
      .limit(1);
    if (superAdmins[0]) return superAdmins[0];

    const serviceAccounts = await this.db
      .select()
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.isServiceAccount, true),
          eq(users.status, 'active'),
        ),
      )
      .limit(1);
    if (serviceAccounts[0]) return serviceAccounts[0];

    const anyUser = await this.db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, tenantId), eq(users.status, 'active')))
      .limit(1);
    return anyUser[0] ?? null;
  }

  async findRecord(
    tenantId: string,
    objectCode: string,
    recordId: string,
  ): Promise<RecordRow | null> {
    const rows = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, objectCode),
          eq(records.id, recordId),
          isNull(records.deletedAt),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async findRecordByField(
    tenantId: string,
    objectCode: string,
    fieldCode: string,
    value: unknown,
  ): Promise<RecordRow | null> {
    if (fieldCode === 'id' && typeof value === 'string') {
      return this.findRecord(tenantId, objectCode, value);
    }
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const rows = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, objectCode),
          isNull(records.deletedAt),
          sql`${records.data} ->> ${fieldCode} = ${text}`,
        ),
      )
      .limit(2);
    return rows[0] ?? null;
  }

  async listRecords(tenantId: string, objectCode: string, limit: number): Promise<RecordRow[]> {
    return this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, objectCode),
          isNull(records.deletedAt),
        ),
      )
      .orderBy(asc(records.createdAt))
      .limit(limit);
  }

  async loadRoleUserIds(tenantId: string, roleCode: string): Promise<string[]> {
    const roleRows = await this.db
      .select({ id: roles.id })
      .from(roles)
      .where(
        and(eq(roles.tenantId, tenantId), eq(roles.code, roleCode), eq(roles.status, 'active')),
      )
      .limit(1);
    const roleId = roleRows[0]?.id;
    if (!roleId) return [];

    const direct = await this.db
      .select({ userId: roleAssignments.subjectId })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.tenantId, tenantId),
          eq(roleAssignments.roleId, roleId),
          eq(roleAssignments.subjectType, 'user'),
        ),
      );

    const orgAssignments = await this.db
      .select({ orgUnitId: roleAssignments.subjectId })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.tenantId, tenantId),
          eq(roleAssignments.roleId, roleId),
          eq(roleAssignments.subjectType, 'org'),
        ),
      );
    const orgIds = orgAssignments.map((row) => row.orgUnitId);
    const fromOrgs =
      orgIds.length === 0
        ? []
        : await this.db
            .select({ userId: employments.userId })
            .from(employments)
            .where(
              and(
                eq(employments.tenantId, tenantId),
                inArray(employments.orgUnitId, orgIds),
                isNull(employments.endAt),
              ),
            );
    return [...new Set([...direct, ...fromOrgs].map((row) => row.userId))];
  }

  async loadOrgLeaderId(
    tenantId: string,
    org: { code?: string; id?: string },
  ): Promise<string | null> {
    const rows = await this.db
      .select({ leaderId: orgUnits.leaderId })
      .from(orgUnits)
      .where(
        and(
          eq(orgUnits.tenantId, tenantId),
          org.id ? eq(orgUnits.id, org.id) : eq(orgUnits.code, org.code ?? ''),
        ),
      )
      .limit(1);
    return rows[0]?.leaderId ?? null;
  }

  async listConfigAdminIds(tenantId: string): Promise<string[]> {
    const superAdmins = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(eq(users.tenantId, tenantId), eq(users.status, 'active'), eq(users.isSuperAdmin, true)),
      );

    const fromRoles = await this.db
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
      .where(and(eq(users.tenantId, tenantId), eq(users.status, 'active')));

    return [...new Set([...superAdmins, ...fromRoles].map((row) => row.id))];
  }

  async insertNotification(input: {
    tenantId: string;
    userId: string;
    category: string;
    title: string;
    cardJson: Record<string, unknown>;
  }): Promise<string> {
    const [row] = await this.db
      .insert(notifications)
      .values(input)
      .returning({ id: notifications.id });
    if (!row) throw new Error('通知写入失败');
    return row.id;
  }
}
