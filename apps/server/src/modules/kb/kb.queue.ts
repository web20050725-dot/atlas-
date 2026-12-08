import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import { env } from '../../common/config/env';

export const KB_QUEUE_NAME = 'kb';

export type KbJob =
  | { type: 'parse'; tenantId: string; docId: string }
  | { type: 'reembed'; tenantId: string; docId?: string };

/** BullMQ 生产者；未配置 Redis 时返回 false，由 KbService 在当前进程内联执行。 */
@Injectable()
export class KbQueue implements OnModuleDestroy {
  private readonly queue: Queue | null;
  private readonly redisUrl: string | undefined;

  constructor() {
    this.redisUrl = env.REDIS_URL;
    this.queue = this.redisUrl
      ? new Queue(KB_QUEUE_NAME, { connection: this.connection(this.redisUrl) })
      : null;
  }

  async enqueue(job: KbJob): Promise<boolean> {
    if (!this.queue) return false;
    const options: JobsOptions = {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { count: 1_000 },
      removeOnFail: { count: 1_000 },
    };
    await this.queue.add(job.type, job, options);
    return true;
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
  }

  private connection(redisUrl: string): {
    host: string;
    port: number;
    username?: string;
    password?: string;
    db?: number;
    tls?: Record<string, never>;
    maxRetriesPerRequest: null;
  } {
    const url = new URL(redisUrl);
    return {
      host: url.hostname,
      port: Number(url.port || 6379),
      ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
      ...(url.pathname.length > 1 ? { db: Number(url.pathname.slice(1)) } : {}),
      ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
      maxRetriesPerRequest: null,
    };
  }
}
