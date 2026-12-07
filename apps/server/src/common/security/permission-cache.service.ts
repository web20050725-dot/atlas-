import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { env } from '../config/env';

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

/**
 * 权限快照与短期安全状态缓存。
 * Redis 未配置或暂时不可用时降级到进程内 Map，保证单机安装开箱可用。
 */
@Injectable()
export class PermissionCacheService implements OnModuleDestroy {
  private readonly logger = new Logger(PermissionCacheService.name);
  private readonly redis: Redis | null;
  private readonly memory = new Map<string, MemoryEntry>();

  constructor() {
    this.redis = env.REDIS_URL
      ? new Redis(env.REDIS_URL, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
        })
      : null;
    this.redis?.on('error', (error: Error) => {
      this.logger.warn(`Redis 权限缓存不可用，降级为进程内缓存：${error.message}`);
    });
  }

  async get<T>(key: string): Promise<T | null> {
    const raw = await this.getString(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      await this.delete(key);
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    const raw = JSON.stringify(value);
    if (this.redis) {
      try {
        await this.ensureConnected();
        await this.redis.set(key, raw, 'EX', ttlSeconds);
        return;
      } catch {
        // fall through to memory
      }
    }
    this.memory.set(key, { value: raw, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async delete(key: string): Promise<void> {
    this.memory.delete(key);
    if (this.redis) {
      try {
        await this.ensureConnected();
        await this.redis.del(key);
      } catch {
        // memory already cleared
      }
    }
  }

  async deleteByPrefix(prefix: string): Promise<void> {
    for (const key of [...this.memory.keys()]) {
      if (key.startsWith(prefix)) this.memory.delete(key);
    }
    if (!this.redis) return;
    try {
      await this.ensureConnected();
      let cursor = '0';
      do {
        const [next, keys] = await this.redis.scan(
          cursor,
          'MATCH',
          `${prefix.replace(/[*?[\]]/g, '\\$&')}*`,
          'COUNT',
          200,
        );
        cursor = next;
        if (keys.length > 0) await this.redis.del(...keys);
      } while (cursor !== '0');
    } catch {
      // local cache already cleared; stale Redis entries expire by TTL
    }
  }

  private async getString(key: string): Promise<string | null> {
    if (this.redis) {
      try {
        await this.ensureConnected();
        const value = await this.redis.get(key);
        if (value !== null) return value;
      } catch {
        // fall through to memory
      }
    }
    const entry = this.memory.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.memory.delete(key);
      return null;
    }
    return entry.value;
  }

  private async ensureConnected(): Promise<void> {
    if (!this.redis) return;
    if (this.redis.status === 'wait') await this.redis.connect();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch {
        this.redis.disconnect();
      }
    }
  }
}
