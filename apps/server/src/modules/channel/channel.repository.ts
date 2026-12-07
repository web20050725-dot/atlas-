import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import {
  channelAccounts,
  channelBindSessions,
  channelDeepLinks,
  channelLoginSessions,
  channelMessages,
  channelPendingActions,
} from '../../common/db/schema/channel';
import { userIdentities, users } from '../../common/db/schema/auth';
import type { ChannelDeepLinkTarget, OpenClawInboundMessage } from './channel.types';

export function newChannelToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashChannelToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface ChannelAccountRow {
  id: string;
  accountId: string;
  displayName: string | null;
  status: string;
  linkedAt: Date | null;
  lastSeenAt: Date | null;
}

@Injectable()
export class ChannelRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async findAccount(
    tenantId: string,
    channelType: string,
    accountId: string,
  ): Promise<ChannelAccountRow | null> {
    const rows = await this.db
      .select({
        id: channelAccounts.id,
        accountId: channelAccounts.accountId,
        displayName: channelAccounts.displayName,
        status: channelAccounts.status,
        linkedAt: channelAccounts.linkedAt,
        lastSeenAt: channelAccounts.lastSeenAt,
      })
      .from(channelAccounts)
      .where(
        and(
          eq(channelAccounts.tenantId, tenantId),
          eq(channelAccounts.channelType, channelType),
          eq(channelAccounts.accountId, accountId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async findTenantByAccount(channelType: string, accountId: string): Promise<string | null> {
    const rows = await this.db
      .select({ tenantId: channelAccounts.tenantId })
      .from(channelAccounts)
      .where(
        and(
          eq(channelAccounts.channelType, channelType),
          eq(channelAccounts.accountId, accountId),
          eq(channelAccounts.status, 'active'),
        ),
      )
      .limit(2);
    return rows.length === 1 ? (rows[0]?.tenantId ?? null) : null;
  }

  async listAccounts(tenantId: string, channelType: string): Promise<ChannelAccountRow[]> {
    return this.db
      .select({
        id: channelAccounts.id,
        accountId: channelAccounts.accountId,
        displayName: channelAccounts.displayName,
        status: channelAccounts.status,
        linkedAt: channelAccounts.linkedAt,
        lastSeenAt: channelAccounts.lastSeenAt,
      })
      .from(channelAccounts)
      .where(
        and(eq(channelAccounts.tenantId, tenantId), eq(channelAccounts.channelType, channelType)),
      )
      .orderBy(desc(channelAccounts.linkedAt));
  }

  async upsertAccount(input: {
    tenantId: string;
    channelType: string;
    accountId: string;
    displayName?: string;
    credentialRefEnc?: string;
    linkedAt?: Date;
  }): Promise<void> {
    const now = new Date();
    await this.db
      .insert(channelAccounts)
      .values({
        tenantId: input.tenantId,
        channelType: input.channelType,
        accountId: input.accountId,
        displayName: input.displayName,
        credentialRefEnc: input.credentialRefEnc,
        status: 'active',
        linkedAt: input.linkedAt ?? now,
        lastSeenAt: now,
      })
      .onConflictDoUpdate({
        target: [channelAccounts.tenantId, channelAccounts.channelType, channelAccounts.accountId],
        set: {
          displayName: input.displayName,
          credentialRefEnc: input.credentialRefEnc,
          status: 'active',
          linkedAt: input.linkedAt ?? now,
          lastSeenAt: now,
          updatedAt: now,
        },
      });
  }

  async findActiveLoginSession(
    tenantId: string,
    channelType: string,
  ): Promise<typeof channelLoginSessions.$inferSelect | null> {
    const rows = await this.db
      .select()
      .from(channelLoginSessions)
      .where(
        and(
          eq(channelLoginSessions.tenantId, tenantId),
          eq(channelLoginSessions.channelType, channelType),
          eq(channelLoginSessions.status, 'pending'),
          gt(channelLoginSessions.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(channelLoginSessions.createdAt))
      .limit(1);
    return rows[0] ?? null;
  }

  async createLoginSession(input: {
    tenantId: string;
    channelType: string;
    tokenHash: string;
    qrEnc: string;
    gatewaySessionKey?: string;
    createdBy: string;
    expiresAt: Date;
  }): Promise<typeof channelLoginSessions.$inferSelect> {
    const rows = await this.db
      .insert(channelLoginSessions)
      .values({
        tenantId: input.tenantId,
        channelType: input.channelType,
        tokenHash: input.tokenHash,
        qrEnc: input.qrEnc,
        gatewaySessionKey: input.gatewaySessionKey,
        createdBy: input.createdBy,
        expiresAt: input.expiresAt,
      })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('创建扫码会话失败');
    return row;
  }

  async findLoginSession(
    tenantId: string,
    id: string,
  ): Promise<typeof channelLoginSessions.$inferSelect | null> {
    const rows = await this.db
      .select()
      .from(channelLoginSessions)
      .where(and(eq(channelLoginSessions.tenantId, tenantId), eq(channelLoginSessions.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async updateLoginSession(
    id: string,
    patch: Partial<typeof channelLoginSessions.$inferInsert>,
  ): Promise<void> {
    await this.db
      .update(channelLoginSessions)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(channelLoginSessions.id, id));
  }

  async findActiveIdentity(
    tenantId: string,
    userId: string,
    channelType: string,
  ): Promise<typeof userIdentities.$inferSelect | null> {
    const rows = await this.db
      .select()
      .from(userIdentities)
      .where(
        and(
          eq(userIdentities.tenantId, tenantId),
          eq(userIdentities.userId, userId),
          eq(userIdentities.channelType, channelType),
          eq(userIdentities.status, 'active'),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async findActiveExternalIdentity(input: {
    tenantId: string;
    channelType: string;
    accountId: string;
    externalId: string;
  }): Promise<typeof userIdentities.$inferSelect | null> {
    const rows = await this.db
      .select()
      .from(userIdentities)
      .where(
        and(
          eq(userIdentities.tenantId, input.tenantId),
          eq(userIdentities.channelType, input.channelType),
          eq(userIdentities.accountId, input.accountId),
          eq(userIdentities.externalId, input.externalId),
          eq(userIdentities.status, 'active'),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async bindIdentity(input: {
    tenantId: string;
    userId: string;
    channelType: string;
    accountId: string;
    externalId: string;
    displayName?: string;
    credentialsEnc?: string;
  }): Promise<typeof userIdentities.$inferSelect> {
    return this.db.transaction(async (tx) => {
      const now = new Date();
      await tx
        .update(userIdentities)
        .set({ status: 'revoked', revokedAt: now })
        .where(
          and(
            eq(userIdentities.tenantId, input.tenantId),
            eq(userIdentities.userId, input.userId),
            eq(userIdentities.channelType, input.channelType),
            eq(userIdentities.status, 'active'),
          ),
        );
      await tx
        .update(userIdentities)
        .set({ status: 'revoked', revokedAt: now })
        .where(
          and(
            eq(userIdentities.tenantId, input.tenantId),
            eq(userIdentities.channelType, input.channelType),
            eq(userIdentities.accountId, input.accountId),
            eq(userIdentities.externalId, input.externalId),
            eq(userIdentities.status, 'active'),
          ),
        );
      const rows = await tx
        .insert(userIdentities)
        .values({
          tenantId: input.tenantId,
          userId: input.userId,
          channelType: input.channelType,
          accountId: input.accountId,
          externalId: input.externalId,
          displayName: input.displayName,
          credentialsEnc: input.credentialsEnc,
          status: 'active',
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error('绑定通道身份失败');
      return row;
    });
  }

  async findUserByEmployeeNoAndPhone(
    tenantId: string,
    employeeNo: string,
    phone: string,
  ): Promise<typeof users.$inferSelect | null> {
    const rows = await this.db
      .select()
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.employeeNo, employeeNo),
          eq(users.phone, phone),
          eq(users.status, 'active'),
          eq(users.isServiceAccount, false),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async createBindSession(input: {
    tenantId: string;
    channelType: string;
    accountId: string;
    externalId: string;
    displayName?: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<typeof channelBindSessions.$inferSelect> {
    const rows = await this.db.insert(channelBindSessions).values(input).returning();
    const row = rows[0];
    if (!row) throw new Error('创建绑定会话失败');
    return row;
  }

  async findPendingBindByExternal(input: {
    tenantId: string;
    channelType: string;
    accountId: string;
    externalId: string;
  }): Promise<typeof channelBindSessions.$inferSelect | null> {
    const rows = await this.db
      .select()
      .from(channelBindSessions)
      .where(
        and(
          eq(channelBindSessions.tenantId, input.tenantId),
          eq(channelBindSessions.channelType, input.channelType),
          eq(channelBindSessions.accountId, input.accountId),
          eq(channelBindSessions.externalId, input.externalId),
          eq(channelBindSessions.status, 'pending'),
          gt(channelBindSessions.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(channelBindSessions.createdAt))
      .limit(1);
    return rows[0] ?? null;
  }

  async findBindSessionById(id: string): Promise<typeof channelBindSessions.$inferSelect | null> {
    const rows = await this.db
      .select()
      .from(channelBindSessions)
      .where(eq(channelBindSessions.id, id))
      .limit(1);
    return rows[0] ?? null;
  }

  async findBindSession(
    tenantId: string,
    id: string,
  ): Promise<typeof channelBindSessions.$inferSelect | null> {
    const rows = await this.db
      .select()
      .from(channelBindSessions)
      .where(and(eq(channelBindSessions.tenantId, tenantId), eq(channelBindSessions.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  async incrementBindAttempts(id: string): Promise<number> {
    const rows = await this.db
      .update(channelBindSessions)
      .set({ attempts: sql`${channelBindSessions.attempts} + 1`, updatedAt: new Date() })
      .where(eq(channelBindSessions.id, id))
      .returning({ attempts: channelBindSessions.attempts });
    return rows[0]?.attempts ?? 0;
  }

  async updateBindSession(
    id: string,
    patch: Partial<typeof channelBindSessions.$inferInsert>,
  ): Promise<void> {
    await this.db
      .update(channelBindSessions)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(channelBindSessions.id, id));
  }

  async createInboundMessage(input: {
    tenantId: string;
    channelType: string;
    accountId: string;
    message: OpenClawInboundMessage;
  }): Promise<string | null> {
    const rows = await this.db
      .insert(channelMessages)
      .values({
        tenantId: input.tenantId,
        channelType: input.channelType,
        accountId: input.accountId,
        externalMessageId: input.message.messageId,
        direction: 'inbound',
        payloadJson: {
          eventId: input.message.eventId,
          text: input.message.text,
          timestamp: input.message.timestamp.toISOString(),
        },
        status: 'received',
      })
      .onConflictDoNothing()
      .returning({ id: channelMessages.id });
    return rows[0]?.id ?? null;
  }

  async markInboundMessage(
    id: string,
    status: 'processed' | 'failed',
    errorMessage?: string,
    userId?: string,
  ): Promise<void> {
    await this.db
      .update(channelMessages)
      .set({
        status,
        errorMessage: errorMessage?.slice(0, 1000),
        userId,
        processedAt: new Date(),
      })
      .where(eq(channelMessages.id, id));
  }

  async createOutboundMessage(input: {
    tenantId: string;
    channelType: string;
    accountId: string;
    externalMessageId: string;
    userId?: string;
    payload: Record<string, unknown>;
    status: 'sent' | 'failed';
    errorMessage?: string;
  }): Promise<void> {
    await this.db
      .insert(channelMessages)
      .values({
        tenantId: input.tenantId,
        channelType: input.channelType,
        accountId: input.accountId,
        externalMessageId: input.externalMessageId,
        direction: 'outbound',
        userId: input.userId,
        payloadJson: input.payload,
        status: input.status,
        errorMessage: input.errorMessage,
        processedAt: new Date(),
      })
      .onConflictDoNothing();
  }

  async createPendingActions(
    rows: Array<{
      tenantId: string;
      channelType: string;
      accountId: string;
      externalId: string;
      userId: string;
      replyCode: string;
      actionType: string;
      targetType: string;
      targetId: string;
      messageId?: string;
      expiresAt: Date;
    }>,
  ): Promise<void> {
    if (rows.length === 0) return;
    await this.db.insert(channelPendingActions).values(rows);
  }

  async listPendingActions(
    tenantId: string,
    channelType: string,
    accountId: string,
    externalId: string,
  ): Promise<Array<typeof channelPendingActions.$inferSelect>> {
    return this.db
      .select()
      .from(channelPendingActions)
      .where(
        and(
          eq(channelPendingActions.tenantId, tenantId),
          eq(channelPendingActions.channelType, channelType),
          eq(channelPendingActions.accountId, accountId),
          eq(channelPendingActions.externalId, externalId),
          isNull(channelPendingActions.consumedAt),
          gt(channelPendingActions.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(channelPendingActions.createdAt));
  }

  async consumePendingAction(id: string): Promise<boolean> {
    const rows = await this.db
      .update(channelPendingActions)
      .set({ consumedAt: new Date() })
      .where(and(eq(channelPendingActions.id, id), isNull(channelPendingActions.consumedAt)))
      .returning({ id: channelPendingActions.id });
    return rows.length > 0;
  }

  async changePendingActionType(id: string, actionType: string, expiresAt: Date): Promise<void> {
    await this.db
      .update(channelPendingActions)
      .set({ actionType, expiresAt })
      .where(eq(channelPendingActions.id, id));
  }

  async createDeepLink(input: {
    tenantId: string;
    userId: string;
    tokenHash: string;
    target: ChannelDeepLinkTarget;
    expiresAt: Date;
  }): Promise<void> {
    await this.db.insert(channelDeepLinks).values({
      tenantId: input.tenantId,
      userId: input.userId,
      tokenHash: input.tokenHash,
      targetType: input.target.targetType,
      targetId: input.target.id,
      expiresAt: input.expiresAt,
    });
  }

  async consumeDeepLink(tokenHash: string): Promise<typeof channelDeepLinks.$inferSelect | null> {
    const rows = await this.db
      .update(channelDeepLinks)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(channelDeepLinks.tokenHash, tokenHash),
          isNull(channelDeepLinks.consumedAt),
          gt(channelDeepLinks.expiresAt, new Date()),
        ),
      )
      .returning();
    return rows[0] ?? null;
  }

  async statusCounts(
    tenantId: string,
    channelType: string,
  ): Promise<{
    activeIdentities: number;
    pendingBindings: number;
    lastInboundAt: Date | null;
    lastOutboundAt: Date | null;
  }> {
    const [identityRows, bindingRows, inboundRows, outboundRows] = await Promise.all([
      this.db
        .select({ value: sql<number>`count(*)::int` })
        .from(userIdentities)
        .where(
          and(
            eq(userIdentities.tenantId, tenantId),
            eq(userIdentities.channelType, channelType),
            eq(userIdentities.status, 'active'),
          ),
        ),
      this.db
        .select({ value: sql<number>`count(*)::int` })
        .from(channelBindSessions)
        .where(
          and(
            eq(channelBindSessions.tenantId, tenantId),
            eq(channelBindSessions.channelType, channelType),
            eq(channelBindSessions.status, 'pending'),
            gt(channelBindSessions.expiresAt, new Date()),
          ),
        ),
      this.db
        .select({ value: channelMessages.createdAt })
        .from(channelMessages)
        .where(
          and(
            eq(channelMessages.tenantId, tenantId),
            eq(channelMessages.channelType, channelType),
            eq(channelMessages.direction, 'inbound'),
          ),
        )
        .orderBy(desc(channelMessages.createdAt))
        .limit(1),
      this.db
        .select({ value: channelMessages.createdAt })
        .from(channelMessages)
        .where(
          and(
            eq(channelMessages.tenantId, tenantId),
            eq(channelMessages.channelType, channelType),
            eq(channelMessages.direction, 'outbound'),
          ),
        )
        .orderBy(desc(channelMessages.createdAt))
        .limit(1),
    ]);
    return {
      activeIdentities: identityRows[0]?.value ?? 0,
      pendingBindings: bindingRows[0]?.value ?? 0,
      lastInboundAt: inboundRows[0]?.value ?? null,
      lastOutboundAt: outboundRows[0]?.value ?? null,
    };
  }
}
