import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Worker } from 'bullmq';
import { KbService } from '@atlas/server/dist/modules/kb/kb.service';
import {
  KB_OCR_QUEUE_NAME,
  KB_QUEUE_NAME,
  type KbJob,
  type KbOcrJob,
} from '@atlas/server/dist/modules/kb/kb.queue';

@Injectable()
export class KbWorkerAdapter implements OnModuleDestroy {
  private readonly logger = new Logger(KbWorkerAdapter.name);
  private worker?: Worker;
  private ocrWorker?: Worker;

  constructor(private readonly kb: KbService) {}

  async start(): Promise<void> {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) {
      this.logger.warn('未配置 REDIS_URL，知识库解析与 OCR 由 API 进程内联执行');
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
    this.worker = new Worker(
      KB_QUEUE_NAME,
      async (job) => {
        await this.kb.processJob(job.data as KbJob);
      },
      { connection, concurrency: 2 },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.error(`知识库任务 ${job?.id ?? 'unknown'} 失败：${error.message}`);
    });
    // WP-30：图片/扫描页 OCR 使用独立队列与较低并发，避免阻塞主正文解析。
    this.ocrWorker = new Worker(
      KB_OCR_QUEUE_NAME,
      async (job) => {
        await this.kb.processOcrJob(job.data as KbOcrJob);
      },
      { connection, concurrency: 1 },
    );
    this.ocrWorker.on('failed', (job, error) => {
      this.logger.error(`知识库 OCR 任务 ${job?.id ?? 'unknown'} 失败：${error.message}`);
    });
    await Promise.all([this.worker.waitUntilReady(), this.ocrWorker.waitUntilReady()]);
    this.logger.log(`BullMQ 知识库队列已就绪：${KB_QUEUE_NAME} / ${KB_OCR_QUEUE_NAME}`);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.worker?.close(), this.ocrWorker?.close()]);
  }
}
