import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker, type JobsOptions } from 'bullmq';
import { AutomationService } from '@atlas/server/dist/modules/automation/automation.service';
import type { AutomationQueue } from '@atlas/server/dist/modules/automation/outbox.dispatcher';

const QUEUE_NAME = 'domain-events';

@Injectable()
export class BullQueueAdapter implements AutomationQueue, OnModuleDestroy {
  private readonly logger = new Logger(BullQueueAdapter.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(private readonly automation: AutomationService) {}

  async start(): Promise<void> {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) {
      this.logger.warn('未配置 REDIS_URL，worker 使用进程内联模式消费发件箱');
      return;
    }
    const url = new URL(redisUrl);
    const connection = {
      host: url.hostname,
      port: Number(url.port || 6379),
      ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
      ...(url.pathname.length > 1 ? { db: Number(url.pathname.slice(1)) } : {}),
      ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
      maxRetriesPerRequest: null,
    };
    this.queue = new Queue(QUEUE_NAME, { connection });
    this.worker = new Worker(
      QUEUE_NAME,
      async (job) => {
        await this.automation.processEvent(String(job.data.eventId));
      },
      { connection, concurrency: 5 },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.error(`自动化事件 ${job?.id ?? 'unknown'} 消费失败：${error.message}`);
    });
    await this.queue.waitUntilReady();
    this.logger.log(`BullMQ 队列已就绪：${QUEUE_NAME}`);
  }

  async enqueue(eventId: string): Promise<void> {
    if (!this.queue) {
      await this.automation.processEvent(eventId);
      return;
    }
    const options: JobsOptions = {
      jobId: eventId,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 1000 },
    };
    await this.queue.add('dispatch', { eventId }, options);
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
