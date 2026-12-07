import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import WebSocket from 'ws';
import { env } from '../../../common/config/env';
import {
  CHANNEL_CONFIG,
  type ChannelConfig,
  type OpenClawGateway,
  type OpenClawLoginStart,
  type OpenClawLoginStatus,
  type OpenClawSendInput,
  type OpenClawSendResult,
} from '../channel.types';

interface JsonRpcResponse {
  type: 'res';
  id: string;
  ok: boolean;
  payload?: unknown;
  error?: { code?: string; message?: string; details?: unknown };
}

interface JsonRpcEvent {
  type: 'event';
  event: string;
  payload?: unknown;
}

type JsonRpcFrame = JsonRpcResponse | JsonRpcEvent | { type: 'req' };

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const CONNECT_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 30_000;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * OpenClaw Gateway 的 WebSocket 操作员客户端（协议 v4）。
 *
 * 只调用 `web.login.start`、`channels.status` 与 `send` 三个通道能力，
 * 不调用 OpenClaw 的 chat/session/agent 方法；入站消息由 OpenClaw 侧
 * 以 `message_received` 钩子回调 Atlas 内网接口，避免在 worker 重复 iLink 长轮询。
 */
@Injectable()
export class OpenClawGatewayService implements OpenClawGateway, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OpenClawGatewayService.name);
  private socket: WebSocket | null = null;
  private hello: Record<string, unknown> | null = null;
  private stopped = false;
  private connecting: Promise<void> | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectDelayMs = 1_000;
  private connectRequestId: string | null = null;
  private helloResolve: (() => void) | null = null;
  private helloReject: ((error: Error) => void) | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly inboundHandlers = new Set<(event: unknown) => void>();

  constructor(@Inject(CHANNEL_CONFIG) private readonly config: ChannelConfig) {}

  get enabled(): boolean {
    return Boolean(this.config.gatewayUrl && this.config.gatewayToken);
  }

  get connected(): boolean {
    return Boolean(this.socket && this.socket.readyState === WebSocket.OPEN && this.hello);
  }

  onModuleInit(): void {
    if (!this.enabled) {
      this.logger.warn('未配置 OPENCLAW_GATEWAY_URL/TOKEN，OpenClaw 微信通道保持禁用');
      return;
    }
    void this.connect().catch((error: unknown) => {
      this.logger.warn(`OpenClaw Gateway 首次连接失败，将后台重试：${errorText(error)}`);
    });
  }

  onModuleDestroy(): void {
    this.stopped = true;
    this.clearReconnect();
    this.socket?.close();
    this.rejectAll(new Error('OpenClaw Gateway 客户端已关闭'));
    this.rejectHello(new Error('OpenClaw Gateway 客户端已关闭'));
  }

  onInbound(handler: (event: unknown) => void): () => void {
    this.inboundHandlers.add(handler);
    return () => this.inboundHandlers.delete(handler);
  }

  async startLogin(input: { channel: string; accountId: string }): Promise<OpenClawLoginStart> {
    const result = asRecord(
      await this.request('web.login.start', {
        channel: input.channel,
        accountId: input.accountId,
        force: true,
        timeoutMs: 120_000,
      }),
    );
    if (!result) {
      throw new AppException(ERROR_CODES.CHAN_NOT_CONFIGURED, 'OpenClaw 未返回扫码会话', 502);
    }
    const qrDataUrl =
      text(result.qrDataUrl) ?? text(result.qrDataURL) ?? text(result.qr) ?? text(result.qrcode);
    if (!qrDataUrl) {
      throw new AppException(
        ERROR_CODES.CHAN_NOT_CONFIGURED,
        'OpenClaw 未返回二维码，请检查微信插件是否已启用',
        502,
      );
    }
    return {
      qrDataUrl,
      sessionKey: text(result.sessionKey) ?? text(result.key),
      status: text(result.status),
    };
  }

  async getLoginStatus(input: {
    channel: string;
    accountId: string;
  }): Promise<OpenClawLoginStatus> {
    const result = asRecord(
      await this.request('channels.status', {
        channel: input.channel,
        probe: true,
        timeoutMs: 8_000,
      }),
    );
    if (!result) {
      return { linked: false, accountId: input.accountId, status: 'unknown' };
    }
    const channels = asRecord(result.channels) ?? {};
    const channelKeys = [input.channel, 'openclaw-weixin', 'weixin', 'wechat', 'clawbot'];
    const channelInfo = channelKeys
      .map((key) => asRecord(channels[key]))
      .find((value) => value !== undefined);
    const accountsRaw = asRecord(result.channelAccounts) ?? {};
    const accountList = channelKeys
      .map((key) => accountsRaw[key])
      .find((value) => Array.isArray(value));
    const candidates = Array.isArray(accountList)
      ? accountList
          .map(asRecord)
          .filter((value): value is Record<string, unknown> => Boolean(value))
      : [];
    const account =
      candidates.find((value) => text(value.accountId) === input.accountId) ?? candidates[0];
    const linked = Boolean(
      account?.linked === true ||
      account?.connected === true ||
      account?.running === true ||
      channelInfo?.linked === true ||
      channelInfo?.connected === true,
    );
    return {
      linked,
      accountId: text(account?.accountId) ?? input.accountId,
      displayName: text(account?.name) ?? text(account?.displayName),
      status: text(account?.healthState) ?? text(channelInfo?.status),
      lastError: text(account?.lastError) ?? undefined,
    };
  }

  async sendText(input: OpenClawSendInput): Promise<OpenClawSendResult> {
    const result = asRecord(
      await this.request('send', {
        to: input.to,
        message: input.text,
        channel: this.config.openclawChannel,
        accountId: input.accountId,
        idempotencyKey: input.idempotencyKey,
      }),
    );
    return { messageId: text(result?.messageId) ?? text(result?.id) };
  }

  private async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.enabled) {
      throw new AppException(ERROR_CODES.CHAN_NOT_CONFIGURED, 'OpenClaw 微信通道未配置', 503);
    }
    await this.connect();
    if (!this.connected || !this.socket) {
      throw new AppException(ERROR_CODES.CHAN_NOT_CONFIGURED, 'OpenClaw Gateway 未连接', 503);
    }
    const id = randomUUID();
    const response = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AppException(ERROR_CODES.CHAN_NOT_CONFIGURED, 'OpenClaw Gateway 请求超时', 504));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
    });
    this.socket.send(JSON.stringify({ type: 'req', id, method, params }));
    return response;
  }

  private async connect(): Promise<void> {
    if (this.connected) return;
    if (!this.enabled) {
      throw new AppException(ERROR_CODES.CHAN_NOT_CONFIGURED, 'OpenClaw 微信通道未配置', 503);
    }
    if (this.connecting) return this.connecting;
    this.connecting = this.openSocket().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const url = this.config.gatewayUrl;
      if (!url) {
        reject(new AppException(ERROR_CODES.CHAN_NOT_CONFIGURED, '缺少 OpenClaw 地址', 503));
        return;
      }
      const socket = new WebSocket(url);
      this.socket = socket;
      this.hello = null;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        socket.close();
        this.helloResolve = null;
        this.helloReject = null;
        reject(new AppException(ERROR_CODES.CHAN_NOT_CONFIGURED, 'OpenClaw 握手超时', 504));
      }, CONNECT_TIMEOUT_MS);

      this.helloResolve = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.helloResolve = null;
        this.helloReject = null;
        resolve();
      };
      this.helloReject = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.helloResolve = null;
        this.helloReject = null;
        reject(error);
      };

      socket.on('message', (data) => {
        this.handleFrame(typeof data === 'string' ? data : data.toString());
      });
      socket.on('close', (code, reason) => {
        this.hello = null;
        this.rejectAll(new Error(`OpenClaw Gateway 连接关闭（${code}）`));
        this.rejectHello(new Error(`OpenClaw Gateway 连接关闭（${code}）`));
        this.scheduleReconnect();
        this.logger.warn(`OpenClaw Gateway 连接关闭：${code} ${reason.toString()}`);
      });
      socket.on('error', (error) => {
        this.logger.warn(`OpenClaw Gateway 连接错误：${error.message}`);
        this.rejectHello(error);
      });
    });
  }

  private handleFrame(raw: string): void {
    let frame: JsonRpcFrame;
    try {
      frame = JSON.parse(raw) as JsonRpcFrame;
    } catch {
      this.logger.warn('OpenClaw Gateway 返回非 JSON 帧，已忽略');
      return;
    }
    if (frame.type === 'event') {
      if (frame.event === 'connect.challenge') {
        this.sendConnect();
        return;
      }
      for (const handler of this.inboundHandlers) {
        handler(frame);
      }
      return;
    }
    if (frame.type !== 'res') return;
    if (frame.id === this.connectRequestId) {
      this.connectRequestId = null;
      if (!frame.ok) {
        this.rejectHello(new Error(frame.error?.message ?? 'OpenClaw 握手被拒绝'));
        return;
      }
    }
    const payload = asRecord(frame.payload);
    if (payload?.type === 'hello-ok') {
      this.hello = payload;
      this.reconnectDelayMs = 1_000;
      this.logger.log(
        `OpenClaw Gateway 已连接（v${String(payload.protocol ?? '?')}，${this.config.openclawChannel}）`,
      );
      this.helloResolve?.();
      return;
    }
    const pending = this.pending.get(frame.id);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(frame.id);
      if (frame.ok) pending.resolve(frame.payload);
      else pending.reject(new Error(frame.error?.message ?? 'OpenClaw 请求失败'));
    }
  }

  private sendConnect(): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    try {
      const id = randomUUID();
      this.connectRequestId = id;
      this.socket.send(
        JSON.stringify({
          type: 'req',
          id,
          method: 'connect',
          params: {
            minProtocol: 4,
            maxProtocol: 4,
            client: {
              id: 'gateway-client',
              version: env.APP_VERSION,
              platform: process.platform,
              mode: 'backend',
            },
            role: 'operator',
            scopes: ['operator.read', 'operator.write', 'operator.admin'],
            caps: [],
            commands: [],
            permissions: {},
            auth: { token: this.config.gatewayToken },
            locale: 'zh-CN',
            userAgent: `atlas-server/${env.APP_VERSION}`,
          },
        }),
      );
    } catch (error) {
      this.rejectHello(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || !this.enabled || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, 30_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch(() => {
        this.scheduleReconnect();
      });
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private rejectHello(error: Error): void {
    this.helloReject?.(error);
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
