import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, gte, lte, sql, sum, type SQL } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { agentRuns } from '../../common/db/schema/agent-runtime';
import { systemSettings } from '../../common/db/schema/system';

export type AgentRunRow = typeof agentRuns.$inferSelect;

export interface AgentRunListFilters {
  tenantId: string;
  page: number;
  pageSize: number;
  mode?: string;
  status?: string;
  from?: Date;
  to?: Date;
}

export interface AgentRunSummary {
  total: number;
  succeeded: number;
  degraded: number;
  failed: number;
  failover: number;
  avgLatencyMs: number;
  promptTokens: number;
  completionTokens: number;
}

@Injectable()
export class AgentRuntimeRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async createRun(input: {
    tenantId: string;
    userId: string | null;
    conversationId: string | null;
    mode: string;
    channel: string;
    inputSummary: string;
    traceId?: string | null;
  }): Promise<AgentRunRow> {
    const rows = await this.db.insert(agentRuns).values(input).returning();
    const row = rows[0];
    if (!row) throw new Error('Agent 运行记录写入失败');
    return row;
  }

  async finishRun(
    id: string,
    input: {
      status: string;
      messageId?: string | null;
      steps: unknown[];
      model?: string | null;
      failoverUsed: boolean;
      toolCallCount: number;
      promptTokens: number;
      completionTokens: number;
      latencyMs: number;
      errorCode?: string | null;
      errorMessage?: string | null;
    },
  ): Promise<void> {
    await this.db
      .update(agentRuns)
      .set({
        status: input.status,
        messageId: input.messageId ?? null,
        stepsJson: input.steps,
        model: input.model ?? null,
        failoverUsed: input.failoverUsed,
        toolCallCount: input.toolCallCount,
        promptTokens: input.promptTokens,
        completionTokens: input.completionTokens,
        latencyMs: input.latencyMs,
        errorCode: input.errorCode ?? null,
        errorMessage: input.errorMessage?.slice(0, 500) ?? null,
        finishedAt: new Date(),
      })
      .where(eq(agentRuns.id, id));
  }

  async findRun(tenantId: string, id: string): Promise<AgentRunRow | null> {
    const rows = await this.db
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listRuns(input: AgentRunListFilters): Promise<{
    items: AgentRunRow[];
    total: number;
    summary: AgentRunSummary;
  }> {
    const conditions: SQL[] = [eq(agentRuns.tenantId, input.tenantId)];
    if (input.mode) conditions.push(eq(agentRuns.mode, input.mode));
    if (input.status) conditions.push(eq(agentRuns.status, input.status));
    if (input.from) conditions.push(gte(agentRuns.createdAt, input.from));
    if (input.to) conditions.push(lte(agentRuns.createdAt, input.to));
    const where = and(...conditions);

    const [items, totalRows, summaryRows] = await Promise.all([
      this.db
        .select()
        .from(agentRuns)
        .where(where)
        .orderBy(desc(agentRuns.createdAt))
        .limit(input.pageSize)
        .offset((input.page - 1) * input.pageSize),
      this.db.select({ value: count() }).from(agentRuns).where(where),
      this.db
        .select({
          total: count(),
          succeeded: sql<number>`count(*) filter (where ${agentRuns.status} = 'succeeded')`,
          degraded: sql<number>`count(*) filter (where ${agentRuns.status} = 'degraded')`,
          failed: sql<number>`count(*) filter (where ${agentRuns.status} = 'failed')`,
          failover: sql<number>`count(*) filter (where ${agentRuns.failoverUsed} = true)`,
          avgLatencyMs: sql<number>`coalesce(avg(${agentRuns.latencyMs}), 0)`,
          promptTokens: sum(agentRuns.promptTokens),
          completionTokens: sum(agentRuns.completionTokens),
        })
        .from(agentRuns)
        .where(where),
    ]);
    const summary = summaryRows[0];
    return {
      items,
      total: Number(totalRows[0]?.value ?? 0),
      summary: {
        total: Number(summary?.total ?? 0),
        succeeded: Number(summary?.succeeded ?? 0),
        degraded: Number(summary?.degraded ?? 0),
        failed: Number(summary?.failed ?? 0),
        failover: Number(summary?.failover ?? 0),
        avgLatencyMs: Math.round(Number(summary?.avgLatencyMs ?? 0)),
        promptTokens: Number(summary?.promptTokens ?? 0),
        completionTokens: Number(summary?.completionTokens ?? 0),
      },
    };
  }

  async getSetting(
    tenantId: string,
    category: string,
    key: string,
  ): Promise<Record<string, unknown> | null> {
    const rows = await this.db
      .select({ value: systemSettings.valueJson })
      .from(systemSettings)
      .where(
        and(
          eq(systemSettings.tenantId, tenantId),
          eq(systemSettings.category, category),
          eq(systemSettings.key, key),
        ),
      )
      .limit(1);
    const value = rows[0]?.value;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  async upsertSetting(
    tenantId: string,
    category: string,
    key: string,
    value: Record<string, unknown>,
    updatedBy: string | null,
  ): Promise<void> {
    await this.db
      .insert(systemSettings)
      .values({
        tenantId,
        category,
        key,
        valueJson: value,
        updatedBy,
      })
      .onConflictDoUpdate({
        target: [systemSettings.tenantId, systemSettings.category, systemSettings.key],
        set: { valueJson: value, updatedBy, updatedAt: new Date() },
      });
  }
}