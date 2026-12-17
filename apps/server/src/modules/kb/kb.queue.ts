import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import { env } from '../../common/config/env';

export const KB_QUEUE_NAME = 'kb';
export const KB_OCR_QUEUE_NAME = 'kb-ocr';

export type KbJob =
  | { type: 'parse'; tenantId: string; docId: string }
  | { type: 'reembed'; tenantId: string; docId?: string };

export interface KbOcrJob {
  type: 'ocr';
  tenantId: string;
  docId: string;
}

/** BullMQ 生产者；未配置 Redis 时返回 false，由 KbService 在当前进程内联执行。 */
@Injectable()
export class KbQueue implements OnModuleDestroy {
  private readonly queue: Queue | null;

  constructor() {
    const redisUrl = env.REDIS_URL;
    this.queue = redisUrl
      ? new Queue(KB_QUEUE_NAME, { connection: connectionFromUrl(redisUrl) })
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
}

/** WP-30：图片/扫描页 OCR 独立队列 `kb-ocr`，不阻塞主正文解析入库。 */
@Injectable()
export class KbOcrQueue implements OnModuleDestroy {
  private readonly queue: Queue | null;

  constructor() {
    const redisUrl = env.REDIS_URL;
    this.queue = redisUrl
      ? new Queue(KB_OCR_QUEUE_NAME, { connection: connectionFromUrl(redisUrl) })
      : null;
  }

  async enqueue(job: KbOcrJob): Promise<boolean> {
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
}

function connectionFromUrl(redisUrl: string): {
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
