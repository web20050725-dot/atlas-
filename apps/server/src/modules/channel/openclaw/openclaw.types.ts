import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { OpenClawInboundMessage } from '../channel.types';

const NULLABLE_STRING = z.string().trim().max(4000).optional();

const senderSchema = z
  .union([
    z.string().trim().min(1).max(256),
    z
      .object({
        id: NULLABLE_STRING,
        senderId: NULLABLE_STRING,
        name: NULLABLE_STRING,
        displayName: NULLABLE_STRING,
        phone: NULLABLE_STRING,
      })
      .passthrough(),
  ])
  .optional();

const messageSchema = z
  .union([
    z.string().max(4000),
    z
      .object({
        id: NULLABLE_STRING,
        messageId: NULLABLE_STRING,
        text: NULLABLE_STRING,
        body: NULLABLE_STRING,
        content: NULLABLE_STRING,
        type: NULLABLE_STRING,
        conversationKind: z.enum(['direct', 'group', 'channel']).optional(),
        chatType: NULLABLE_STRING,
      })
      .passthrough(),
  ])
  .optional();

const inboundSchema = z
  .object({
    eventId: NULLABLE_STRING,
    id: NULLABLE_STRING,
    event: NULLABLE_STRING,
    type: NULLABLE_STRING,
    channel: NULLABLE_STRING,
    channelId: NULLABLE_STRING,
    accountId: NULLABLE_STRING,
    direction: NULLABLE_STRING,
    from: senderSchema,
    sender: senderSchema,
    senderId: NULLABLE_STRING,
    author: senderSchema,
    message: messageSchema,
    messageId: NULLABLE_STRING,
    text: NULLABLE_STRING,
    body: NULLABLE_STRING,
    content: NULLABLE_STRING,
    conversationKind: z.enum(['direct', 'group', 'channel']).optional(),
    chatType: NULLABLE_STRING,
    timestamp: z.union([z.number(), z.string()]).optional(),
    ts: z.union([z.number(), z.string()]).optional(),
  })
  .passthrough();

const SUPPORTED_CHANNELS = new Set([
  'wechat_clawbot',
  'openclaw',
  'openclaw-weixin',
  'weixin',
  'wechat',
  'clawbot',
]);

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function senderOf(payload: Record<string, unknown>): {
  id?: string;
  displayName?: string;
} {
  for (const candidate of [payload.from, payload.sender, payload.author]) {
    if (typeof candidate === 'string') {
      const id = stringValue(candidate);
      if (id) return { id };
    }
    const record = objectValue(candidate);
    if (record) {
      const id =
        stringValue(record.id) ??
        stringValue(record.senderId) ??
        stringValue(record.externalId) ??
        stringValue(record.openId);
      if (id) {
        return {
          id,
          displayName: stringValue(record.displayName) ?? stringValue(record.name),
        };
      }
    }
  }
  const id = stringValue(payload.senderId);
  return id ? { id } : {};
}

function textOf(payload: Record<string, unknown>): string | undefined {
  const message = payload.message;
  if (typeof message === 'string') return stringValue(message);
  const record = objectValue(message);
  if (record) {
    const type = stringValue(record.type)?.toLowerCase();
    if (type && !['text', 'chat', 'message'].includes(type)) return undefined;
    const text =
      stringValue(record.text) ?? stringValue(record.body) ?? stringValue(record.content);
    if (text) return text;
  }
  return stringValue(payload.text) ?? stringValue(payload.body) ?? stringValue(payload.content);
}

function dateOf(payload: Record<string, unknown>): Date {
  const raw = payload.timestamp ?? payload.ts;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return new Date(raw < 10_000_000_000 ? raw * 1000 : raw);
  }
  if (typeof raw === 'string') {
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric > 0) {
      return new Date(numeric < 10_000_000_000 ? numeric * 1000 : numeric);
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function conversationKindOf(payload: Record<string, unknown>): 'direct' | 'group' | 'channel' {
  const message = objectValue(payload.message);
  const kind =
    payload.conversationKind ?? message?.conversationKind ?? payload.chatType ?? message?.chatType;
  if (kind === 'group' || kind === 'channel') return kind;
  return 'direct';
}

/**
 * 解析 OpenClaw Gateway 事件 / 内网回调中的入站私信。
 *
 * 返回 null 表示不是可处理的微信私信（群聊、出站回显、媒体消息等）。
 * 消息 ID 在 OpenClaw 未提供时使用内容摘要生成，保证同一回调重放幂等。
 */
export function parseOpenClawInbound(payload: unknown): OpenClawInboundMessage | null {
  const parsed = inboundSchema.safeParse(payload);
  if (!parsed.success) return null;
  const data = parsed.data;
  if (data.direction === 'outbound') return null;

  const channel = data.channel ?? data.channelId;
  if (channel && !SUPPORTED_CHANNELS.has(channel)) return null;

  const conversationKind = conversationKindOf(data);
  if (conversationKind !== 'direct') return null;

  const sender = senderOf(data);
  const text = textOf(data);
  if (!sender.id || !text) return null;

  const messageObject = objectValue(data.message);
  const messageId =
    stringValue(messageObject?.id) ??
    stringValue(messageObject?.messageId) ??
    stringValue(data.messageId) ??
    stringValue(data.eventId) ??
    stringValue(data.id) ??
    stringValue(data.event) ??
    `auto_${createHash('sha256')
      .update(JSON.stringify({ sender: sender.id, text, ts: data.timestamp ?? data.ts }))
      .digest('hex')
      .slice(0, 24)}`;

  const accountId = stringValue(data.accountId) ?? '';
  return {
    eventId: stringValue(data.eventId) ?? messageId,
    messageId,
    accountId,
    externalId: sender.id,
    displayName: sender.displayName,
    text,
    conversationKind,
    timestamp: dateOf(data),
  };
}
