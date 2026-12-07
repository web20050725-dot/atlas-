import { Inject, Injectable } from '@nestjs/common';
import { renderWechatText, type UnifiedCard } from '@atlas/card';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type {
  NotificationChannelAdapter,
  NotificationChannelType,
  NotificationMessage,
} from '../../notify/notification.types';
import {
  CHANNEL_CONFIG,
  OPENCLAW_GATEWAY,
  type ChannelConfig,
  type ChannelDeepLinkTarget,
  type OpenClawGateway,
} from '../channel.types';
import { ChannelRepository } from '../channel.repository';
import { ChannelLinkService } from '../channel-link.service';

const CHANNEL_TYPE: NotificationChannelType = 'wechat_clawbot';
const PENDING_CODES = ['1', '2'] as const;

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function toChannelTarget(target: NotificationMessage['target']): ChannelDeepLinkTarget | undefined {
  if (!target) return undefined;
  return { targetType: target.targetType, id: target.id };
}

@Injectable()
export class OpenClawChannelAdapter implements NotificationChannelAdapter {
  readonly channelType = CHANNEL_TYPE;

  constructor(
    @Inject(CHANNEL_CONFIG) private readonly config: ChannelConfig,
    @Inject(OPENCLAW_GATEWAY) private readonly gateway: OpenClawGateway,
    @Inject(ChannelRepository) private readonly repository: ChannelRepository,
    @Inject(ChannelLinkService) private readonly links: ChannelLinkService,
  ) {}

  get enabled(): boolean {
    return this.gateway.enabled;
  }

  async send(message: NotificationMessage): Promise<void> {
    const identity = await this.repository.findActiveIdentity(
      message.tenantId,
      message.userId,
      CHANNEL_TYPE,
    );
    if (!identity?.externalId) {
      throw new AppException(ERROR_CODES.CHAN_NOT_BOUND, '员工尚未绑定微信', 409);
    }
    const accountId = identity.accountId || this.config.openclawAccountId;
    const target = toChannelTarget(message.target);
    const link = target
      ? await this.links.create(message.tenantId, message.userId, target)
      : undefined;
    const card = this.buildCard(message, link?.url);
    const text = renderWechatText(card, {
      detailUrl: link?.url,
      maxTextLength: 1500,
    });

    const callbackActions = card.actions.filter((action) => action.kind === 'callback');
    const expiresAt = new Date(Date.now() + this.config.pendingActionTtlMs);
    if (target) {
      await this.repository.createPendingActions(
        callbackActions.slice(0, PENDING_CODES.length).map((action, index) => ({
          tenantId: message.tenantId,
          channelType: CHANNEL_TYPE,
          accountId,
          externalId: identity.externalId,
          userId: message.userId,
          replyCode: action.replyHint ?? PENDING_CODES[index] ?? String(index + 1),
          actionType: action.key === 'reject' ? 'reject' : 'approve',
          targetType: target.targetType,
          targetId: target.id,
          messageId: message.notificationId,
          expiresAt,
        })),
      );
    }

    const idempotencyKey = `notify:${message.notificationId}:${message.userId}:${CHANNEL_TYPE}`;
    try {
      const sent = await this.gateway.sendText({
        to: identity.externalId,
        text,
        accountId,
        idempotencyKey,
      });
      await this.repository.createOutboundMessage({
        tenantId: message.tenantId,
        channelType: CHANNEL_TYPE,
        accountId,
        externalMessageId: sent.messageId ?? idempotencyKey,
        userId: message.userId,
        payload: { notificationId: message.notificationId },
        status: 'sent',
      });
    } catch (error) {
      await this.repository.createOutboundMessage({
        tenantId: message.tenantId,
        channelType: CHANNEL_TYPE,
        accountId,
        externalMessageId: idempotencyKey,
        userId: message.userId,
        payload: { notificationId: message.notificationId },
        status: 'failed',
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  async healthCheck(tenantId: string): Promise<{ enabled: boolean; connected: boolean }> {
    const counts = await this.repository.statusCounts(tenantId, CHANNEL_TYPE);
    return {
      enabled: this.gateway.enabled && counts.activeIdentities > 0,
      connected: this.gateway.connected,
    };
  }

  private buildCard(message: NotificationMessage, detailUrl?: string): UnifiedCard {
    const type =
      message.category === 'todo' || message.category === 'flow'
        ? 'todo'
        : message.category === 'guide'
          ? 'guide_question'
          : message.target?.targetType === 'changeset'
            ? 'preview'
            : 'notice';
    const actions: UnifiedCard['actions'] = [];
    if (message.target?.targetType === 'task') {
      actions.push(
        {
          key: 'approve',
          label: '同意',
          style: 'primary',
          kind: 'callback',
          replyHint: '1',
          target: { type: 'task', id: message.target.id },
        },
        {
          key: 'reject',
          label: '驳回',
          style: 'danger',
          kind: 'callback',
          replyHint: '2',
          target: { type: 'task', id: message.target.id },
        },
      );
    }
    if (message.target && detailUrl) {
      actions.push({
        key: 'detail',
        label: '查看详情',
        style: 'default',
        kind: 'link',
        target: {
          type: message.target.targetType === 'automation' ? 'record' : message.target.targetType,
          id: message.target.id,
        },
      });
    }
    return {
      id: message.notificationId,
      type,
      title: message.title,
      subtitle: message.urgent ? '加急' : undefined,
      fields: message.body
        ? [
            {
              label: '内容',
              value: truncate(message.body.replace(/\s+/g, ' ').trim(), 160),
            },
          ]
        : [],
      actions,
      footer: '回复数字处理，回复「帮助」查看指令',
      ...(detailUrl ? { detailUrl } : {}),
    };
  }
}
