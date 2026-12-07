import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, gte, lte, type SQL } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { auditLogs } from '../../common/db/schema/report';

export type AuditResult = 'ok' | 'denied' | 'failed';

export interface AuditEntry {
  tenantId: string;
  userId?: string | null;
  channel?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  detail?: Record<string, unknown>;
  result: AuditResult;
  ip?: string | null;
  traceId?: string | null;
}

export interface AuditQuery {
  tenantId: string;
  from?: Date;
  to?: Date;
  userId?: string;
  action?: string;
  result?: AuditResult;
  traceId?: string;
  page: number;
  pageSize: number;
}

@Injectable()
export class AuditRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async append(entry: AuditEntry): Promise<void> {
    await this.db.insert(auditLogs).values({
      tenantId: entry.tenantId,
      userId: entry.userId ?? null,
      channel: entry.channel ?? null,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      detailJson: entry.detail ?? {},
      result: entry.result,
      ip: entry.ip ?? null,
      traceId: entry.traceId ?? null,
    });
  }

  async query(input: AuditQuery): Promise<{
    items: Array<typeof auditLogs.$inferSelect>;
    total: number;
  }> {
    const conditions: SQL[] = [eq(auditLogs.tenantId, input.tenantId)];
    if (input.from) {
      conditions.push(gte(auditLogs.ts, input.from));
    }
    if (input.to) {
      conditions.push(lte(auditLogs.ts, input.to));
    }
    if (input.userId) {
      conditions.push(eq(auditLogs.userId, input.userId));
    }
    if (input.action) {
      conditions.push(eq(auditLogs.action, input.action));
    }
    if (input.result) {
      conditions.push(eq(auditLogs.result, input.result));
    }
    if (input.traceId) {
      conditions.push(eq(auditLogs.traceId, input.traceId));
    }

    const where = and(...conditions);
    const [totalRows, items] = await Promise.all([
      this.db.select({ value: count() }).from(auditLogs).where(where),
      this.db
        .select()
        .from(auditLogs)
        .where(where)
        .orderBy(desc(auditLogs.ts))
        .limit(input.pageSize)
        .offset((input.page - 1) * input.pageSize),
    ]);

    return {
      items,
      total: Number(totalRows[0]?.value ?? 0),
    };
  }
}
