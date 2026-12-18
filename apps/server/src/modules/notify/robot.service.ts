import { createHmac } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, lte } from 'drizzle-orm';
import {
  renderDingtalkCard,
  renderWebCard,
  renderWechatText,
  renderWecomCard,
  type UnifiedCard,
} from '@atlas/card';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { AesGcmService } from '../../common/security/aes-gcm.service';
import {
  assertOutboundUrlAllowed,
  parseOutboundAllowHosts,
  pinnedOutboundRequest,
} from '../../common/security/outbound-url.guard';
import {
  notifyRobotDeliveries,
  notifyRobots,
  type NotifyRobotAttempt,
  type NotifyRobotChannelType,
} from '../../common/db/schema/notify-robot';
import type { AuthContext } from '../auth/auth.types';
import { assertPermission } from '../../common/auth/permissions';
import type { NotificationCategory } from './notification.types';

export type RobotRow = typeof notifyRobots.$inferSelect;
export type RobotDeliveryRow = typeof notifyRobotDeliveries.$inferSelect;

export interface RobotDispatchInput {
  tenantId: string;
  notificationId: string;
  category: NotificationCategory;
  title: string;
  body: string;
  card: Record<string, unknown>;
  urgent?: boolean;
  target?: { targetType: string; id: string };
  now?: Date;
}

export interface SafeRobotView {
  code: string;
  name: string;
  channelType: NotifyRobotChannelType;
  categories: string[];
  enabled: boolean;
  description: string | null;
  hasWebhookUrl: boolean;
  hasSecret: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface RobotDeliveryView {
  id: string;
  robotCode: string;
  robotName: string;
  notificationId: string | null;
  category: string;
  title: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: Date | null;
  sentAt: Date | null;
  errorMessage: string | null;
  attempts: NotifyRobotAttempt[];
  createdAt: Date;
}

/** 指数退避：第 1 次失败 1 分钟后重试，第 2 次失败 5 分钟后重试。 */
export function robotRetryDelayMs(attemptNumber: number): number {
  return Math.min(3_600_000, 60_000 * 5 ** Math.max(0, attemptNumber - 1));
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildUnifiedCard(input: RobotDispatchInput): UnifiedCard {
  const type =
    input.category === 'todo' || input.category === 'flow'
      ? 'todo'
      : input.category === 'guide'
        ? 'guide_question'
        : 'notice';
  const body = input.body.replace(/\s+/g, ' ').trim();
  return {
    id: input.notificationId,
    type,
    title: input.title,
    subtitle: input.urgent ? '加急' : undefined,
    fields: body ? [{ label: '内容', value: truncate(body, 200) }] : [],
    actions: [],
    footer: 'Atlas 通知 · 群机器人',
  };
}

@Injectable()
export class RobotService {
  private readonly logger = new Logger(RobotService.name);
  private readonly db: Database;
  private readonly aes: AesGcmService;

  constructor(@Inject(DATABASE) db: Database, @Inject(AesGcmService) aes: AesGcmService) {
    this.db = db;
    this.aes = aes;
  }

  async listRobots(auth: AuthContext): Promise<SafeRobotView[]> {
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    const rows = await this.db
      .select()
      .from(notifyRobots)
      .where(eq(notifyRobots.tenantId, auth.tenant.id))
      .orderBy(desc(notifyRobots.createdAt));
    return rows.map((row) => this.toSafeView(row));
  }

  async listDeliveries(
    auth: AuthContext,
    query: { robotCode?: string; limit: number },
  ): Promise<RobotDeliveryView[]> {
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    const conditions = [eq(notifyRobotDeliveries.tenantId, auth.tenant.id)];
    if (query.robotCode) conditions.push(eq(notifyRobots.code, query.robotCode));
    const rows = await this.db
      .select({
        delivery: notifyRobotDeliveries,
        robotCode: notifyRobots.code,
        robotName: notifyRobots.name,
      })
      .from(notifyRobotDeliveries)
      .innerJoin(notifyRobots, eq(notifyRobots.id, notifyRobotDeliveries.robotId))
      .where(and(...conditions))
      .orderBy(desc(notifyRobotDeliveries.createdAt))
      .limit(query.limit);
    return rows.map((row) => ({
      id: row.delivery.id,
      robotCode: row.robotCode,
      robotName: row.robotName,
      notificationId: row.delivery.notificationId,
      category: row.delivery.category,
      title: row.delivery.title,
      status: row.delivery.status,
      attemptCount: row.delivery.attemptCount,
      maxAttempts: row.delivery.maxAttempts,
      nextAttemptAt: row.delivery.nextAttemptAt,
      sentAt: row.delivery.sentAt,
      errorMessage: row.delivery.errorMessage,
      attempts: row.delivery.attemptsJson,
      createdAt: row.delivery.createdAt,
    }));
  }

  /** 通知落库后触发：按机器人订阅的分类创建投递记录并立即尝试一次。 */
  async dispatch(input: RobotDispatchInput): Promise<number> {
    const now = input.now ?? new Date();
    const robots = await this.db
      .select()
      .from(notifyRobots)
      .where(and(eq(notifyRobots.tenantId, input.tenantId), eq(notifyRobots.enabled, true)));
    const matched = robots.filter(
      (robot) =>
        robot.categoriesJson.length === 0 || robot.categoriesJson.includes(input.category),
    );
    let dispatched = 0;
    for (const robot of matched) {
      try {
        const [delivery] = await this.db
          .insert(notifyRobotDeliveries)
          .values({
            tenantId: input.tenantId,
            robotId: robot.id,
            notificationId: input.notificationId,
            category: input.category,
            title: input.title,
            cardJson: input.card,
            status: 'pending',
            maxAttempts: 3,
            attemptsJson: [],
          })
          .returning();
        if (!delivery) continue;
        await this.attemptDelivery(delivery, robot, input, now);
        dispatched += 1;
      } catch (error) {
        this.logger.warn(`群机器人 ${robot.code} 投递记录创建失败：${errorText(error)}`);
      }
    }
    return dispatched;
  }

  /** 由 worker（或通知服务 deliverDue）周期调用：处理到期的失败重试投递。 */
  async deliverDue(now = new Date(), limit = 50): Promise<number> {
    const rows = await this.db
      .select({ delivery: notifyRobotDeliveries, robot: notifyRobots })
      .from(notifyRobotDeliveries)
      .innerJoin(notifyRobots, eq(notifyRobots.id, notifyRobotDeliveries.robotId))
      .where(
        and(
          eq(notifyRobotDeliveries.status, 'pending'),
          lte(notifyRobotDeliveries.nextAttemptAt, now),
        ),
      )
      .orderBy(notifyRobotDeliveries.nextAttemptAt)
      .limit(limit);
    let processed = 0;
    for (const row of rows) {
      const card = row.delivery.cardJson;
      const input: RobotDispatchInput = {
        tenantId: row.delivery.tenantId,
        notificationId: row.delivery.notificationId ?? '',
        category: row.delivery.category as NotificationCategory,
        title: row.delivery.title,
        body: typeof card.body === 'string' ? card.body : '',
        card,
        urgent: card.urgent === true,
        target:
          card.target && typeof card.target === 'object'
            ? (card.target as { targetType: string; id: string })
            : undefined,
        now,
      };
      await this.attemptDelivery(row.delivery, row.robot, input, now);
      processed += 1;
    }
    return processed;
  }

  private async attemptDelivery(
    delivery: RobotDeliveryRow,
    robot: RobotRow,
    input: RobotDispatchInput,
    now: Date,
  ): Promise<void> {
    const attemptNumber = delivery.attemptCount + 1;
    const attempts: NotifyRobotAttempt[] = [...delivery.attemptsJson];
    if (!robot.enabled) {
      attempts.push({
        attempt: attemptNumber,
        at: now.toISOString(),
        status: 'failed',
        error: 'ROBOT_DISABLED',
      });
      await this.db
        .update(notifyRobotDeliveries)
        .set({
          status: 'skipped',
          attemptCount: attemptNumber,
          attemptsJson: attempts,
          errorMessage: 'ROBOT_DISABLED',
          nextAttemptAt: null,
          updatedAt: now,
        })
        .where(eq(notifyRobotDeliveries.id, delivery.id));
      return;
    }
    try {
      const result = await this.send(robot, input);
      attempts.push({
        attempt: attemptNumber,
        at: now.toISOString(),
        status: 'sent',
        httpStatus: result.status,
      });
      await this.db
        .update(notifyRobotDeliveries)
        .set({
          status: 'sent',
          attemptCount: attemptNumber,
          attemptsJson: attempts,
          errorMessage: null,
          nextAttemptAt: null,
          sentAt: now,
          updatedAt: now,
        })
        .where(eq(notifyRobotDeliveries.id, delivery.id));
    } catch (error) {
      const message = errorText(error).slice(0, 1000);
      attempts.push({
        attempt: attemptNumber,
        at: now.toISOString(),
        status: 'failed',
        error: message,
      });
      const exhausted = attemptNumber >= delivery.maxAttempts;
      await this.db
        .update(notifyRobotDeliveries)
        .set({
          status: exhausted ? 'failed' : 'pending',
          attemptCount: attemptNumber,
          attemptsJson: attempts,
          errorMessage: message,
          nextAttemptAt: exhausted
            ? null
            : new Date(now.getTime() + robotRetryDelayMs(attemptNumber)),
          updatedAt: now,
        })
        .where(eq(notifyRobotDeliveries.id, delivery.id));
    }
  }

  private async send(
    robot: RobotRow,
    input: RobotDispatchInput,
  ): Promise<{ status: number; body: string }> {
    const allowHosts = parseOutboundAllowHosts();
    const webhookUrl = this.aes.decrypt(robot.webhookUrlEnc);
    // 发送前再次执行完整 DNS 出站校验，防止配置后 DNS 变更导致 SSRF。
    await assertOutboundUrlAllowed(webhookUrl, { allowHosts });
    const card = buildUnifiedCard(input);
    let url = webhookUrl;
    let body: string;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (robot.channelType === 'wecom') {
      body = JSON.stringify(renderWecomCard(card).payload);
    } else if (robot.channelType === 'dingtalk') {
      body = JSON.stringify(renderDingtalkCard(card).payload);
      if (robot.secretEnc) {
        const secret = this.aes.decrypt(robot.secretEnc);
        const timestamp = Date.now();
        const sign = createHmac('sha256', secret)
          .update(`${timestamp}\n${secret}`)
          .digest('base64');
        const target = new URL(webhookUrl);
        target.searchParams.set('timestamp', String(timestamp));
        target.searchParams.set('sign', sign);
        url = target.toString();
      }
    } else {
      body = JSON.stringify({
        event: 'notification',
        notification: {
          id: input.notificationId,
          category: input.category,
          title: input.title,
          body: input.body,
          urgent: input.urgent === true,
          ...(input.target ? { target: input.target } : {}),
        },
        card: (renderWebCard(card).payload as { card: UnifiedCard }).card,
        text: renderWechatText(card),
      });
      if (robot.secretEnc) {
        const secret = this.aes.decrypt(robot.secretEnc);
        headers['X-Atlas-Signature'] = `sha256=${createHmac('sha256', secret)
          .update(body)
          .digest('hex')}`;
      }
    }
    const response = await pinnedOutboundRequest(
      url,
      { method: 'POST', headers, body, timeoutMs: 8000 },
      { allowHosts },
    );
    if (!response.ok) {
      throw new Error(`群机器人返回 HTTP ${response.status}`);
    }
    if (response.text.trim()) {
      try {
        const parsed = JSON.parse(response.text) as Record<string, unknown>;
        if (typeof parsed.errcode === 'number' && parsed.errcode !== 0) {
          throw new Error(`群机器人返回 errcode=${parsed.errcode}：${String(parsed.errmsg ?? '')}`);
        }
        if (parsed.ok === false || parsed.success === false) {
          throw new Error(`群机器人返回失败：${truncate(response.text, 200)}`);
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('群机器人返回')) throw error;
        // 非 JSON 响应（如纯文本 ok）且 HTTP 2xx 视为成功。
      }
    }
    return { status: response.status, body: response.text };
  }

  private toSafeView(row: RobotRow): SafeRobotView {
    return {
      code: row.code,
      name: row.name,
      channelType: row.channelType as NotifyRobotChannelType,
      categories: row.categoriesJson,
      enabled: row.enabled,
      description: row.description,
      hasWebhookUrl: Boolean(row.webhookUrlEnc),
      hasSecret: Boolean(row.secretEnc),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}