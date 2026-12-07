import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { env } from '../../common/config/env';

/** 配置发布后的跨实例版本广播；Redis 不可用时由各实例按 config_version 自然失效。 */
@Injectable()
export class ConfigBroadcastService implements OnModuleDestroy {
  private readonly logger = new Logger(ConfigBroadcastService.name);
  private readonly redis: Redis | null;

  constructor() {
    this.redis = env.REDIS_URL
      ? new Redis(env.REDIS_URL, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
        })
      : null;
    this.redis?.on('error', (error: Error) => {
      this.logger.warn(`Redis 配置广播不可用：${error.message}`);
    });
  }

  async publishVersion(input: {
    tenantId: string;
    version: number;
    changesetId: string;
  }): Promise<void> {
    if (!this.redis) return;
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      await this.redis.publish('atlas:config:version', JSON.stringify(input));
    } catch (error) {
      this.logger.warn(
        `配置版本广播失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.quit();
    } catch {
      this.redis.disconnect();
    }
  }
}
