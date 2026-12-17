import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, gte, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { guestSupportConfigs, guestSupportLogs } from '../../common/db/schema/agent-runtime';

export type GuestSupportConfigRow = typeof guestSupportConfigs.$inferSelect;
export type GuestSupportLogRow = typeof guestSupportLogs.$inferSelect;

function newShareKey(): string {
  return `gs_${randomBytes(16).toString('hex')}`;
}

@Injectable()
export class GuestSupportRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async findByTenant(tenantId: string): Promise<GuestSupportConfigRow | null> {
    const rows = await this.db
      .select()
      .from(guestSupportConfigs)
      .where(eq(guestSupportConfigs.tenantId, tenantId))
      .limit(1);
    return rows[0] ?? null;
  }

  async findByShareKey(shareKey: string): Promise<GuestSupportConfigRow | null> {
    const rows = await this.db
      .select()
      .from(guestSupportConfigs)
      .where(eq(guestSupportConfigs.shareKey, shareKey))
      .limit(1);
    return rows[0] ?? null;
  }

  async ensure(tenantId: string, userId: string | null): Promise<GuestSupportConfigRow> {
    const existing = await this.findByTenant(tenantId);
    if (existing) return existing;
    await this.db
      .insert(guestSupportConfigs)
      .values({ tenantId, shareKey: newShareKey(), updatedBy: userId })
      .onConflictDoNothing({ target: guestSupportConfigs.tenantId });
    const created = await this.findByTenant(tenantId);
    if (!created) throw new Error('访客客服配置初始化失败');
    return created;
  }

  async update(
    tenantId: string,
    input: {
      enabled: boolean;
      title: string;
      welcome: string;
      rateLimitRpm: number;
      blockedWords: string[];
      updatedBy: string | null;
    },
  ): Promise<GuestSupportConfigRow> {
    const rows = await this.db
      .insert(guestSupportConfigs)
      .values({ tenantId, shareKey: newShareKey(), ...input })
      .onConflictDoUpdate({
        target: guestSupportConfigs.tenantId,
        set: { ...input, updatedAt: new Date() },
      })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('访客客服配置保存失败');
    return row;
  }

  async rotateShareKey(tenantId: string, userId: string | null): Promise<GuestSupportConfigRow> {
    await this.ensure(tenantId, userId);
    const rows = await this.db
      .update(guestSupportConfigs)
      .set({ shareKey: newShareKey(), updatedBy: userId, updatedAt: new Date() })
      .where(eq(guestSupportConfigs.tenantId, tenantId))
      .returning();
    const row = rows[0];
    if (!row) throw new Error('访客客服分享 key 轮换失败');
    return row;
  }

  async insertLog(input: {
    tenantId: string;
    shareKey: string;
    visitorId: string | null;
    ip: string | null;
    question: string;
    answer: string | null;
    citations: unknown[];
    blocked: boolean;
    blockReason: string | null;
    hitCount: number;
  }): Promise<void> {
    await this.db.insert(guestSupportLogs).values({
      tenantId: input.tenantId,
      shareKey: input.shareKey,
      visitorId: input.visitorId,
      ip: input.ip,
      question: input.question.slice(0, 500),
      answer: input.answer,
      citationsJson: input.citations,
      blocked: input.blocked,
      blockReason: input.blockReason,
      hitCount: input.hitCount,
    });
  }

  async stats(tenantId: string): Promise<{
    total: number;
    blocked: number;
    today: number;
    last7Days: Array<{ date: string; count: number; blocked: number }>;
    recent: GuestSupportLogRow[];
  }> {
    const dayStart = sql`date_trunc('day', now())`;
    const [totals, todayRows, dailyRows, recent] = await Promise.all([
      this.db
        .select({
          total: count(),
          blocked: sql<number>`count(*) filter (where ${guestSupportLogs.blocked} = true)`,
        })
        .from(guestSupportLogs)
        .where(eq(guestSupportLogs.tenantId, tenantId)),
      this.db
        .select({ value: count() })
        .from(guestSupportLogs)
        .where(and(eq(guestSupportLogs.tenantId, tenantId), gte(guestSupportLogs.createdAt, dayStart))),
      this.db.execute<{ day: string; count: string; blocked: string }>(sql`
        select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day,
               count(*)::text as count,
               count(*) filter (where blocked = true)::text as blocked
        from guest_support_logs
        where tenant_id = ${tenantId}
          and created_at >= date_trunc('day', now()) - interval '6 days'
        group by 1
        order by 1 asc
      `),
      this.db
        .select()
        .from(guestSupportLogs)
        .where(eq(guestSupportLogs.tenantId, tenantId))
        .orderBy(desc(guestSupportLogs.createdAt))
        .limit(20),
    ]);
    return {
      total: Number(totals[0]?.total ?? 0),
      blocked: Number(totals[0]?.blocked ?? 0),
      today: Number(todayRows[0]?.value ?? 0),
      last7Days: (dailyRows.rows ?? []).map((row) => ({
        date: row.day,
        count: Number(row.count),
        blocked: Number(row.blocked),
      })),
      recent,
    };
  }
}