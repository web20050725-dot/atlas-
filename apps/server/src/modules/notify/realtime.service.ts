import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { env } from '../../common/config/env';

export interface RealtimeEnvelope {
  id: string;
  tenantId: string;
  userId?: string;
  event: string;
  data: unknown;
  at: string;
}

export type RealtimeSender = (event: string, data: unknown) => void;

interface RealtimeSubscriber {
  id: string;
  tenantId: string;
  userId: string;
  send: RealtimeSender;
  close: () => void;
}

const CHANNEL = 'atlas:realtime:events';

/**
 * 实时事件扇出（WP-33）。
 * - 单实例/未配置 Redis 时本地直投；
 * - 配置 REDIS_URL 后通过 Pub/Sub 在全部实例间扇出，各实例只推给本机 SSE 连接；
 * - 事件不落库，断线重连由前端重新拉取未读汇总兜底。
 */
@Injectable()
export class RealtimeService implements OnModuleDestroy {
  private readonly logger = new Logger(RealtimeService.name);
  private readonly subscribers = new Map<string, RealtimeSubscriber>();
  private readonly publisher: Redis | null;
  private readonly subscriber: Redis | null;
  private subscribed = false;
  private subscribing: Promise<void> | null = null;

  constructor() {
    if (!env.REDIS_URL) {
      this.publisher = null;
      this.subscriber = null;
      return;
    }
    const options = {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    };
    this.publisher = new Redis(env.REDIS_URL, options);
    this.subscriber = new Redis(env.REDIS_URL, options);
    this.publisher.on('error', (error: Error) => {
      this.logger.warn(`实时事件发布 Redis 不可用：${error.message}`);
    });
    this.subscriber.on('error', (error: Error) => {
      this.logger.warn(`实时事件订阅 Redis 不可用：${error.message}`);
    });
    this.subscriber.on('message', (channel: string, raw: string) => {
      if (channel !== CHANNEL) return;
      try {
        this.dispatch(JSON.parse(raw) as RealtimeEnvelope);
      } catch (error) {
        this.logger.warn(
          `实时事件解析失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
  }

  subscribe(tenantId: string, userId: string, send: RealtimeSender, close: () => void): () => void {
    const id = randomUUID();
    this.subscribers.set(id, { id, tenantId, userId, send, close });
    return () => {
      this.subscribers.delete(id);
    };
  }

  connectionCount(): number {
    return this.subscribers.size;
  }

  async publishToUser(
    tenantId: string,
    userId: string,
    event: string,
    data: unknown,
  ): Promise<void> {
    await this.publish({ tenantId, userId, event, data });
  }

  async publishToTenant(tenantId: string, event: string, data: unknown): Promise<void> {
    await this.publish({ tenantId, event, data });
  }

  private async publish(input: {
    tenantId: string;
    userId?: string;
    event: string;
    data: unknown;
  }): Promise<void> {
    const envelope: RealtimeEnvelope = {
      id: randomUUID(),
      tenantId: input.tenantId,
      ...(input.userId ? { userId: input.userId } : {}),
      event: input.event,
      data: input.data,
      at: new Date().toISOString(),
    };
    if (this.publisher && this.subscriber) {
      try {
        await this.ensureSubscriber();
        if (this.publisher.status === 'wait') await this.publisher.connect();
        await this.publisher.publish(CHANNEL, JSON.stringify(envelope));
        return;
      } catch (error) {
        this.subscribed = false;
        this.logger.warn(
          `实时事件 Redis 扇出失败，回退本地推送：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    this.dispatch(envelope);
  }

  private async ensureSubscriber(): Promise<void> {
    if (this.subscribed || !this.subscriber) return;
    if (this.subscribing) return this.subscribing;
    this.subscribing = (async () => {
      if (this.subscriber!.status === 'wait') await this.subscriber!.connect();
      await this.subscriber!.subscribe(CHANNEL);
      this.subscribed = true;
    })().finally(() => {
      this.subscribing = null;
    });
    return this.subscribing;
  }

  private dispatch(envelope: RealtimeEnvelope): void {
    for (const [id, subscriber] of this.subscribers) {
      if (subscriber.tenantId !== envelope.tenantId) continue;
      if (envelope.userId && envelope.userId !== subscriber.userId) continue;
      try {
        subscriber.send(envelope.event, envelope.data);
      } catch {
        this.subscribers.delete(id);
        subscriber.close();
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    for (const [id, subscriber] of this.subscribers) {
      this.subscribers.delete(id);
      try {
        subscriber.close();
      } catch {
        // 连接已断开时忽略关闭异常
      }
    }
    for (const client of [this.publisher, this.subscriber]) {
      if (!client) continue;
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    }
  }
}