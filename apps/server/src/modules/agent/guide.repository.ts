import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import {
  agentConversations,
  guideTasks,
  kbDocuments,
  kbMissedQueries,
  tenantProfiles,
} from '../../common/db/schema/agent';
import { flowDefs, flowInstances, flowTasks } from '../../common/db/schema/flow';
import { objectDefs, records } from '../../common/db/schema/meta';
import { dashboards, installedTemplates } from '../../common/db/schema/report';
import { roles } from '../../common/db/schema/iam';
import { orgUnits } from '../../common/db/schema/org';
import { tenants } from '../../common/db/schema/system';
import type { GuideTaskDefinition } from './guide.tasks';

export type GuideTaskRow = typeof guideTasks.$inferSelect;
export type TenantProfileRow = typeof tenantProfiles.$inferSelect;

export interface ConfigCounts {
  orgUnits: number;
  roles: number;
  objects: number;
  flows: number;
  dashboards: number;
  kbDocuments: number;
  installedTemplates: number;
  records: number;
  runningFlows: number;
  objectCodes: string[];
}

@Injectable()
export class GuideRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async getProfile(tenantId: string): Promise<TenantProfileRow | null> {
    const rows = await this.db
      .select()
      .from(tenantProfiles)
      .where(eq(tenantProfiles.tenantId, tenantId))
      .limit(1);
    return rows[0] ?? null;
  }

  async saveProfile(
    tenantId: string,
    profileJson: Record<string, unknown>,
  ): Promise<TenantProfileRow> {
    const rows = await this.db
      .insert(tenantProfiles)
      .values({ tenantId, profileJson, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: tenantProfiles.tenantId,
        set: { profileJson, updatedAt: new Date() },
      })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('企业画像保存失败');
    return row;
  }

  async listTasks(tenantId: string): Promise<GuideTaskRow[]> {
    return this.db
      .select()
      .from(guideTasks)
      .where(eq(guideTasks.tenantId, tenantId))
      .orderBy(desc(guideTasks.priority), guideTasks.createdAt);
  }

  async upsertTasks(tenantId: string, definitions: GuideTaskDefinition[]): Promise<void> {
    for (const item of definitions) {
      await this.db
        .insert(guideTasks)
        .values({
          tenantId,
          code: item.code,
          module: item.module,
          title: item.title,
          kind: item.kind,
          priority: item.priority,
          estMinutes: item.estMinutes,
          dependsOn: item.dependsOn ?? [],
          payloadJson: item.payload ?? {},
          evidenceJson: item.evidence ?? null,
          status: item.status ?? 'pending',
        })
        .onConflictDoUpdate({
          target: [guideTasks.tenantId, guideTasks.code],
          set: {
            title: item.title,
            module: item.module,
            kind: item.kind,
            priority: item.priority,
            estMinutes: item.estMinutes,
            dependsOn: item.dependsOn ?? [],
            payloadJson: item.payload ?? {},
            evidenceJson: item.evidence ?? null,
          },
        });
    }
  }

  async skipTask(tenantId: string, code: string): Promise<GuideTaskRow | null> {
    const rows = await this.db
      .update(guideTasks)
      .set({ status: 'skipped' })
      .where(and(eq(guideTasks.tenantId, tenantId), eq(guideTasks.code, code)))
      .returning();
    return rows[0] ?? null;
  }

  async markDone(tenantId: string, codes: string[]): Promise<void> {
    if (codes.length === 0) return;
    await this.db
      .update(guideTasks)
      .set({ status: 'done', doneAt: new Date() })
      .where(
        and(
          eq(guideTasks.tenantId, tenantId),
          eq(guideTasks.status, 'pending'),
          inArray(guideTasks.code, codes),
        ),
      );
  }

  async counts(tenantId: string): Promise<ConfigCounts> {
    const [
      orgCount,
      roleCount,
      objectRows,
      flowCount,
      dashboardCount,
      kbCount,
      templateCount,
      recordCount,
      runningCount,
    ] = await Promise.all([
      this.count(orgUnits, tenantId),
      this.count(roles, tenantId),
      this.db
        .select({ code: objectDefs.code })
        .from(objectDefs)
        .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.status, 'active'))),
      this.count(flowDefs, tenantId),
      this.count(dashboards, tenantId),
      this.count(kbDocuments, tenantId),
      this.count(installedTemplates, tenantId),
      this.count(records, tenantId),
      this.db
        .select({ value: sql<number>`count(*)::int` })
        .from(flowTasks)
        .where(and(eq(flowTasks.tenantId, tenantId), eq(flowTasks.status, 'pending')))
        .then((rows) => rows[0]?.value ?? 0),
    ]);
    return {
      orgUnits: orgCount,
      roles: roleCount,
      objects: objectRows.length,
      flows: flowCount,
      dashboards: dashboardCount,
      kbDocuments: kbCount,
      installedTemplates: templateCount,
      records: recordCount,
      runningFlows: runningCount,
      objectCodes: objectRows.map((row) => row.code),
    };
  }

  private async count(
    table:
      | typeof orgUnits
      | typeof roles
      | typeof flowDefs
      | typeof dashboards
      | typeof kbDocuments
      | typeof installedTemplates
      | typeof records,
    tenantId: string,
  ): Promise<number> {
    const rows = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(table)
      .where(eq(table.tenantId, tenantId));
    return rows[0]?.value ?? 0;
  }

  async listTenantIds(): Promise<string[]> {
    const rows = await this.db.select({ id: tenants.id }).from(tenants);
    return rows.map((row) => row.id);
  }

  async slowFlows(
    tenantId: string,
  ): Promise<Array<{ flowCode: string; count: number; hours: number }>> {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1_000);
    return this.db
      .select({
        flowCode: flowInstances.flowCode,
        count: sql<number>`count(*)::int`,
        hours: sql<number>`avg(extract(epoch from (${flowTasks.doneAt} - ${flowTasks.createdAt})) / 3600)::float`,
      })
      .from(flowTasks)
      .innerJoin(flowInstances, eq(flowTasks.instanceId, flowInstances.id))
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          isNotNull(flowTasks.doneAt),
          gte(flowTasks.createdAt, since),
        ),
      )
      .groupBy(flowInstances.flowCode)
      .having(
        sql`count(*) >= 3 and avg(extract(epoch from (${flowTasks.doneAt} - ${flowTasks.createdAt})) / 3600) > 48`,
      );
  }

  async rejectedObjects(
    tenantId: string,
  ): Promise<Array<{ objectCode: string; total: number; rejected: number }>> {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1_000);
    return this.db
      .select({
        objectCode: records.objectCode,
        total: sql<number>`count(*)::int`,
        rejected: sql<number>`count(*) filter (where ${records.data}->>'biz_status' = 'rejected')::int`,
      })
      .from(records)
      .where(and(eq(records.tenantId, tenantId), gte(records.createdAt, since)))
      .groupBy(records.objectCode)
      .having(
        sql`count(*) >= 3 and count(*) filter (where ${records.data}->>'biz_status' = 'rejected')::float / count(*) > 0.3`,
      );
  }

  async repeatedMisses(tenantId: string): Promise<Array<{ question: string; count: number }>> {
    const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1_000);
    return this.db
      .select({ question: kbMissedQueries.question, count: sql<number>`count(*)::int` })
      .from(kbMissedQueries)
      .where(
        and(
          eq(kbMissedQueries.tenantId, tenantId),
          eq(kbMissedQueries.resolved, false),
          gte(kbMissedQueries.createdAt, since),
        ),
      )
      .groupBy(kbMissedQueries.question)
      .having(sql`count(*) >= 5`)
      .orderBy(desc(sql`count(*)`))
      .limit(5);
  }

  async updateConversation(
    conversationId: string,
    input: { summary?: string; focus?: unknown },
  ): Promise<void> {
    await this.db
      .update(agentConversations)
      .set({
        ...(input.summary === undefined ? {} : { summary: input.summary }),
        ...(input.focus === undefined ? {} : { focusJson: input.focus }),
        updatedAt: new Date(),
      })
      .where(eq(agentConversations.id, conversationId));
  }
}
