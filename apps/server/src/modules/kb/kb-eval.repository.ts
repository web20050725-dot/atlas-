import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, lte, ne, type SQL } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { kbEvalCases, kbEvalRuns } from '../../common/db/schema/agent';

export type KbEvalCaseRow = typeof kbEvalCases.$inferSelect;
export type KbEvalRunRow = typeof kbEvalRuns.$inferSelect;

@Injectable()
export class KbEvalRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async listCases(
    tenantId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: KbEvalCaseRow[]; total: number }> {
    const where = eq(kbEvalCases.tenantId, tenantId);
    const [items, totalRows] = await Promise.all([
      this.db
        .select()
        .from(kbEvalCases)
        .where(where)
        .orderBy(desc(kbEvalCases.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(kbEvalCases).where(where),
    ]);
    return { items, total: Number(totalRows[0]?.value ?? 0) };
  }

  async listCasesForRun(tenantId: string, caseIds?: string[]): Promise<KbEvalCaseRow[]> {
    const conditions: SQL[] = [eq(kbEvalCases.tenantId, tenantId)];
    if (caseIds && caseIds.length > 0) conditions.push(inArray(kbEvalCases.id, caseIds));
    return this.db
      .select()
      .from(kbEvalCases)
      .where(and(...conditions))
      .orderBy(kbEvalCases.createdAt, kbEvalCases.id);
  }

  async createCase(input: {
    tenantId: string;
    question: string;
    expectedDocIds: string[];
    expectedKeywords: string[];
    topK: number;
    createdBy: string;
  }): Promise<KbEvalCaseRow> {
    const rows = await this.db.insert(kbEvalCases).values(input).returning();
    const row = rows[0];
    if (!row) throw new Error('评测用例写入失败');
    return row;
  }

  async deleteCase(tenantId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .delete(kbEvalCases)
      .where(and(eq(kbEvalCases.tenantId, tenantId), eq(kbEvalCases.id, id)))
      .returning({ id: kbEvalCases.id });
    return rows.length > 0;
  }

  async createRun(input: {
    tenantId: string;
    status: string;
    totalCases: number;
    hitCount: number;
    recallAtK: string;
    citationComplianceRate: string;
    avgLatencyMs: number;
    reportJson: unknown;
    createdBy: string;
  }): Promise<KbEvalRunRow> {
    const rows = await this.db.insert(kbEvalRuns).values(input).returning();
    const row = rows[0];
    if (!row) throw new Error('评测运行写入失败');
    return row;
  }

  async listRuns(
    tenantId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: KbEvalRunRow[]; total: number }> {
    const where = eq(kbEvalRuns.tenantId, tenantId);
    const [items, totalRows] = await Promise.all([
      this.db
        .select()
        .from(kbEvalRuns)
        .where(where)
        .orderBy(desc(kbEvalRuns.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(kbEvalRuns).where(where),
    ]);
    return { items, total: Number(totalRows[0]?.value ?? 0) };
  }

  async findRun(tenantId: string, id: string): Promise<KbEvalRunRow | null> {
    const rows = await this.db
      .select()
      .from(kbEvalRuns)
      .where(and(eq(kbEvalRuns.tenantId, tenantId), eq(kbEvalRuns.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async findPreviousRun(
    tenantId: string,
    before: Date,
    excludeId: string,
  ): Promise<KbEvalRunRow | null> {
    const rows = await this.db
      .select()
      .from(kbEvalRuns)
      .where(
        and(
          eq(kbEvalRuns.tenantId, tenantId),
          lte(kbEvalRuns.createdAt, before),
          ne(kbEvalRuns.id, excludeId),
        ),
      )
      .orderBy(desc(kbEvalRuns.createdAt))
      .limit(1);
    return rows[0] ?? null;
  }
}