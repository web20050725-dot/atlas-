import type { UnifiedCard } from '@atlas/card';

export const CHANNEL_TYPES = [
  'wechat_clawbot',
  'h5',
  'wecom',
  'dingtalk',
  'feishu',
  'mp_weixin',
] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const CHANNEL_CONFIG = Symbol('CHANNEL_CONFIG');
export const CHANNEL_ADAPTERS = Symbol('CHANNEL_ADAPTERS');
export const OPENCLAW_GATEWAY = Symbol('OPENCLAW_GATEWAY');

export interface ChannelConfig {
  gatewayUrl?: string;
  gatewayToken?: string;
  openclawChannel: string;
  openclawAccountId: string;
  callbackSecret?: string;
  publicBaseUrl: string;
  h5BaseUrl: string;
  bindTtlMs: number;
  loginTtlMs: number;
  pendingActionTtlMs: number;
  deepLinkTtlMs: number;
}

export interface OpenClawLoginStart {
  qrDataUrl?: string;
  sessionKey?: string;
  status?: string;
}

export interface OpenClawLoginStatus {
  linked: boolean;
  accountId: string;
  displayName?: string;
  status?: string;
  lastError?: string;
}

export interface OpenClawSendInput {
  to: string;
  text: string;
  accountId: string;
  idempotencyKey: string;
}

export interface OpenClawSendResult {
  messageId?: string;
}

/**
 * OpenClaw Gateway 的最小能力面。Atlas 只借用微信扫码登录与消息收发，
 * 不调用 OpenClaw Agent、模型、技能或记忆；实现可以是正式 Gateway WS 客户端，
 * 也可以是测试替身。
 */
export interface OpenClawGateway {
  readonly enabled: boolean;
  readonly connected: boolean;
  startLogin(input: { channel: string; accountId: string }): Promise<OpenClawLoginStart>;
  getLoginStatus(input: { channel: string; accountId: string }): Promise<OpenClawLoginStatus>;
  sendText(input: OpenClawSendInput): Promise<OpenClawSendResult>;
  /** 注册 Gateway 事件回调；返回取消函数。 */
  onInbound(handler: (event: unknown) => void): () => void;
}

export interface OpenClawInboundMessage {
  eventId: string;
  messageId: string;
  accountId: string;
  externalId: string;
  displayName?: string;
  text: string;
  conversationKind: 'direct' | 'group' | 'channel';
  timestamp: Date;
}

export interface ChannelDeepLinkTarget {
  targetType: 'task' | 'record' | 'changeset' | 'guide' | 'automation';
  id: string;
}

export interface ChannelLinkResult {
  token: string;
  url: string;
  expiresAt: Date;
}

/** docs/11 §2 的通用通道适配器接口；WP-15 先落地 wechat_clawbot，WP-16 扩展其余 IM。 */
export interface ChannelAdapter {
  readonly channelType: ChannelType;
  parseInbound(payload: unknown): OpenClawInboundMessage | null;
  sendCard(
    identity: { tenantId: string; userId: string; externalId: string },
    card: UnifiedCard,
  ): Promise<{ messageId?: string }>;
  healthCheck(tenantId: string): Promise<{ enabled: boolean; connected: boolean }>;
}
