import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { agentConversations, agentMessages } from '../../common/db/schema/agent';

export type AgentConversationRow = typeof agentConversations.$inferSelect;
export type AgentMessageRow = typeof agentMessages.$inferSelect;

@Injectable()
export class AgentRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async findReusable(input: {
    tenantId: string;
    userId: string;
    mode: string;
    channel?: string;
    since: Date;
  }): Promise<AgentConversationRow | null> {
    const rows = await this.db
      .select()
      .from(agentConversations)
      .where(
        and(
          eq(agentConversations.tenantId, input.tenantId),
          eq(agentConversations.userId, input.userId),
          eq(agentConversations.mode, input.mode),
          ...(input.channel ? [eq(agentConversations.channel, input.channel)] : []),
          gte(agentConversations.updatedAt, input.since),
        ),
      )
      .orderBy(desc(agentConversations.updatedAt))
      .limit(1);
    return rows[0] ?? null;
  }

  async createConversation(input: {
    tenantId: string;
    userId: string;
    mode: string;
    channel: string;
    focus?: unknown;
  }): Promise<AgentConversationRow> {
    const rows = await this.db
      .insert(agentConversations)
      .values({
        tenantId: input.tenantId,
        userId: input.userId,
        mode: input.mode,
        channel: input.channel,
        focusJson: input.focus ?? null,
      })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('会话创建失败');
    return row;
  }

  async findConversation(tenantId: string, userId: string, id: string) {
    const rows = await this.db
      .select()
      .from(agentConversations)
      .where(
        and(
          eq(agentConversations.tenantId, tenantId),
          eq(agentConversations.userId, userId),
          eq(agentConversations.id, id),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async appendMessage(input: {
    conversationId: string;
    role: 'user' | 'assistant' | 'tool';
    content?: string | null;
    cardJson?: unknown;
    toolCalls?: unknown;
    tokenUsage?: unknown;
  }): Promise<AgentMessageRow> {
    const rows = await this.db
      .insert(agentMessages)
      .values({
        conversationId: input.conversationId,
        role: input.role,
        content: input.content ?? null,
        cardJson: input.cardJson ?? null,
        toolCalls: input.toolCalls ?? null,
        tokenUsage: input.tokenUsage ?? null,
      })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('消息写入失败');
    await this.db
      .update(agentConversations)
      .set({ updatedAt: new Date() })
      .where(eq(agentConversations.id, input.conversationId));
    return row;
  }

  async listMessages(conversationId: string, limit = 100): Promise<AgentMessageRow[]> {
    return this.db
      .select()
      .from(agentMessages)
      .where(eq(agentMessages.conversationId, conversationId))
      .orderBy(asc(agentMessages.createdAt))
      .limit(limit);
  }

  /** 按时间倒序取最近 N 条消息后再恢复正序，避免长会话截断停留在远古历史。 */
  async listRecentMessages(conversationId: string, limit = 20): Promise<AgentMessageRow[]> {
    const rows = await this.db
      .select()
      .from(agentMessages)
      .where(eq(agentMessages.conversationId, conversationId))
      .orderBy(desc(agentMessages.createdAt))
      .limit(limit);
    return rows.reverse();
  }

  /** 微信快捷数字回复只针对最近一条带卡片的助手消息，避免误用历史卡片。 */
  async latestAssistantMessage(conversationId: string): Promise<AgentMessageRow | null> {
    const rows = await this.db
      .select()
      .from(agentMessages)
      .where(
        and(eq(agentMessages.conversationId, conversationId), eq(agentMessages.role, 'assistant')),
      )
      .orderBy(desc(agentMessages.createdAt))
      .limit(1);
    return rows[0] ?? null;
  }
}
