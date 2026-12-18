import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { agentActionDrafts } from '../../common/db/schema/agent';

export type AgentActionDraftRow = typeof agentActionDrafts.$inferSelect;

@Injectable()
export class AgentActionRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async create(input: {
    id?: string;
    tenantId: string;
    userId: string;
    conversationId: string;
    intent: string;
    objectCode: string;
    payload: Record<string, unknown>;
    card: Record<string, unknown>;
    expiresAt: Date;
  }): Promise<AgentActionDraftRow> {
    const rows = await this.db
      .insert(agentActionDrafts)
      .values({
        ...(input.id ? { id: input.id } : {}),
        tenantId: input.tenantId,
        userId: input.userId,
        conversationId: input.conversationId,
        intent: input.intent,
        objectCode: input.objectCode,
        payloadJson: input.payload,
        cardJson: input.card,
        expiresAt: input.expiresAt,
      })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('办事草稿创建失败');
    return row;
  }

  async findById(
    tenantId: string,
    userId: string,
    id: string,
  ): Promise<AgentActionDraftRow | null> {
    const rows = await this.db
      .select()
      .from(agentActionDrafts)
      .where(
        and(
          eq(agentActionDrafts.id, id),
          eq(agentActionDrafts.tenantId, tenantId),
          eq(agentActionDrafts.userId, userId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async claimPending(
    id: string,
    tenantId: string,
    userId: string,
  ): Promise<AgentActionDraftRow | null> {
    const rows = await this.db
      .update(agentActionDrafts)
      .set({ status: 'processing' })
      .where(
        and(
          eq(agentActionDrafts.id, id),
          eq(agentActionDrafts.tenantId, tenantId),
          eq(agentActionDrafts.userId, userId),
          eq(agentActionDrafts.status, 'pending'),
          gt(agentActionDrafts.expiresAt, new Date()),
        ),
      )
      .returning();
    return rows[0] ?? null;
  }

  async markConfirmed(id: string): Promise<void> {
    await this.db
      .update(agentActionDrafts)
      .set({ status: 'confirmed', usedAt: new Date() })
      .where(eq(agentActionDrafts.id, id));
  }

  async markFailed(id: string): Promise<void> {
    await this.db
      .update(agentActionDrafts)
      .set({ status: 'failed', usedAt: new Date() })
      .where(eq(agentActionDrafts.id, id));
  }

  /** 字段校验失败时将草稿从 processing 恢复为 pending，允许用户补齐必填项后继续提交。 */
  async restorePending(id: string): Promise<void> {
    await this.db
      .update(agentActionDrafts)
      .set({ status: 'pending', usedAt: null })
      .where(eq(agentActionDrafts.id, id));
  }

  async markExpired(id: string): Promise<void> {
    await this.db
      .update(agentActionDrafts)
      .set({ status: 'expired', usedAt: new Date() })
      .where(eq(agentActionDrafts.id, id));
  }

  async markCancelled(
    id: string,
    tenantId: string,
    userId: string,
  ): Promise<AgentActionDraftRow | null> {
    const rows = await this.db
      .update(agentActionDrafts)
      .set({ status: 'cancelled', usedAt: new Date() })
      .where(
        and(
          eq(agentActionDrafts.id, id),
          eq(agentActionDrafts.tenantId, tenantId),
          eq(agentActionDrafts.userId, userId),
          eq(agentActionDrafts.status, 'pending'),
        ),
      )
      .returning();
    return rows[0] ?? null;
  }

  async updatePayload(
    id: string,
    tenantId: string,
    userId: string,
    input: { payload: Record<string, unknown>; card: Record<string, unknown>; expiresAt: Date },
  ): Promise<AgentActionDraftRow | null> {
    const rows = await this.db
      .update(agentActionDrafts)
      .set({
        payloadJson: input.payload,
        cardJson: input.card,
        expiresAt: input.expiresAt,
      })
      .where(
        and(
          eq(agentActionDrafts.id, id),
          eq(agentActionDrafts.tenantId, tenantId),
          eq(agentActionDrafts.userId, userId),
          eq(agentActionDrafts.status, 'pending'),
        ),
      )
      .returning();
    return rows[0] ?? null;
  }

  async latestPending(tenantId: string, userId: string, conversationId: string) {
    const rows = await this.db
      .select()
      .from(agentActionDrafts)
      .where(
        and(
          eq(agentActionDrafts.tenantId, tenantId),
          eq(agentActionDrafts.userId, userId),
          eq(agentActionDrafts.conversationId, conversationId),
          eq(agentActionDrafts.status, 'pending'),
        ),
      )
      .orderBy(desc(agentActionDrafts.createdAt))
      .limit(1);
    return rows[0] ?? null;
  }
}
