import { Inject, Injectable } from '@nestjs/common';
import { and, count, eq, gte, lte, sql, sum, type SQL } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { aiUsageLogs } from '../../common/db/schema/agent';
import { systemSettings } from '../../common/db/schema/system';

export interface StoredModelConfig {
  value: Record<string, unknown>;
  encryptedApiKey: string | null;
  updatedAt: Date | null;
}

@Injectable()
export class ModelRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async getGateway(tenantId: string): Promise<StoredModelConfig | null> {
    const rows = await this.db
      .select({
        value: systemSettings.valueJson,
        encryptedApiKey: systemSettings.valueEncrypted,
        updatedAt: systemSettings.updatedAt,
      })
      .from(systemSettings)
      .where(
        and(
          eq(systemSettings.tenantId, tenantId),
          eq(systemSettings.category, 'model'),
          eq(systemSettings.key, 'gateway'),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      value: (row.value ?? {}) as Record<string, unknown>,
      encryptedApiKey: row.encryptedApiKey,
      updatedAt: row.updatedAt ?? null,
    };
  }

  async upsertGateway(input: {
    tenantId: string;
    value: Record<string, unknown>;
    encryptedApiKey: string | null;
    updatedBy: string | null;
  }): Promise<void> {
    await this.db
      .insert(systemSettings)
      .values({
        tenantId: input.tenantId,
        category: 'model',
        key: 'gateway',
        valueJson: input.value,
        valueEncrypted: input.encryptedApiKey,
        updatedBy: input.updatedBy,
      })
      .onConflictDoUpdate({
        target: [systemSettings.tenantId, systemSettings.category, systemSettings.key],
        set: {
          valueJson: input.value,
          valueEncrypted: input.encryptedApiKey,
          updatedBy: input.updatedBy,
          updatedAt: new Date(),
        },
      });
  }

  async listCategory(
    tenantId: string,
    category: string,
  ): Promise<Array<{ key: string; value: unknown; updatedAt: Date | null }>> {
    const rows = await this.db
      .select({
        key: systemSettings.key,
        value: systemSettings.valueJson,
        updatedAt: systemSettings.updatedAt,
      })
      .from(systemSettings)
      .where(and(eq(systemSettings.tenantId, tenantId), eq(systemSettings.category, category)))
      .orderBy(systemSettings.key);
    return rows;
  }

  async recordUsage(input: {
    tenantId: string;
    userId: string | null;
    mode: string;
    model: string;
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    success: boolean;
  }): Promise<void> {
    await this.db.insert(aiUsageLogs).values({
      tenantId: input.tenantId,
      userId: input.userId,
      mode: input.mode,
      model: input.model,
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
      latencyMs: input.latencyMs,
      success: input.success,
    });
  }

  async usageSummary(input: { tenantId: string; from?: Date; to?: Date; mode?: string }): Promise<{
    calls: number;
    failures: number;
    promptTokens: number;
    completionTokens: number;
    avgLatencyMs: number;
    byModel: Array<{
      model: string;
      calls: number;
      promptTokens: number;
      completionTokens: number;
    }>;
  }> {
    const conditions: SQL[] = [eq(aiUsageLogs.tenantId, input.tenantId)];
    if (input.from) conditions.push(gte(aiUsageLogs.createdAt, input.from));
    if (input.to) conditions.push(lte(aiUsageLogs.createdAt, input.to));
    if (input.mode) conditions.push(eq(aiUsageLogs.mode, input.mode));
    const where = and(...conditions);

    const [aggregateRows, byModel] = await Promise.all([
      this.db
        .select({
          calls: count(),
          failures: sql<number>`count(*) filter (where ${aiUsageLogs.success} = false)`,
          promptTokens: sum(aiUsageLogs.promptTokens),
          completionTokens: sum(aiUsageLogs.completionTokens),
          avgLatencyMs: sql<number>`coalesce(avg(${aiUsageLogs.latencyMs}), 0)`,
        })
        .from(aiUsageLogs)
        .where(where),
      this.db
        .select({
          model: aiUsageLogs.model,
          calls: count(),
          promptTokens: sum(aiUsageLogs.promptTokens),
          completionTokens: sum(aiUsageLogs.completionTokens),
        })
        .from(aiUsageLogs)
        .where(where)
        .groupBy(aiUsageLogs.model)
        .orderBy(sql`count(*) desc`),
    ]);

    const aggregate = aggregateRows[0];
    return {
      calls: Number(aggregate?.calls ?? 0),
      failures: Number(aggregate?.failures ?? 0),
      promptTokens: Number(aggregate?.promptTokens ?? 0),
      completionTokens: Number(aggregate?.completionTokens ?? 0),
      avgLatencyMs: Math.round(Number(aggregate?.avgLatencyMs ?? 0)),
      byModel: byModel.map((row) => ({
        model: row.model,
        calls: Number(row.calls),
        promptTokens: Number(row.promptTokens ?? 0),
        completionTokens: Number(row.completionTokens ?? 0),
      })),
    };
  }
}
