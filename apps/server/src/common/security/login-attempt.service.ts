import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Redis } from 'ioredis';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { env } from '../config/env';

interface AttemptStore {
  incrementWindow(key: string, windowSeconds: number): Promise<number>;
  getWindowCount(key: string, windowSeconds: number): Promise<number>;
  setLock(key: string, ttlSeconds: number): Promise<void>;
  getLockTtl(key: string): Promise<number>;
  reset(key: string): Promise<void>;
}

class MemoryAttemptStore implements AttemptStore {
  private readonly windows = new Map<string, number[]>();
  private readonly locks = new Map<string, number>();

  private prune(key: string, windowSeconds: number): number[] {
    const now = Date.now();
    const threshold = now - windowSeconds * 1000;
    const values = (this.windows.get(key) ?? []).filter((timestamp) => timestamp > threshold);
    if (values.length === 0) {
      this.windows.delete(key);
    } else {
      this.windows.set(key, values);
    }
    return values;
  }

  async incrementWindow(key: string, windowSeconds: number): Promise<number> {
    const values = this.prune(key, windowSeconds);
    values.push(Date.now());
    this.windows.set(key, values);
    return values.length;
  }

  async getWindowCount(key: string, windowSeconds: number): Promise<number> {
    return this.prune(key, windowSeconds).length;
  }

  async setLock(key: string, ttlSeconds: number): Promise<void> {
    this.locks.set(key, Date.now() + ttlSeconds * 1000);
  }

  async getLockTtl(key: string): Promise<number> {
    const expiresAt = this.locks.get(key);
    if (!expiresAt) {
      return 0;
    }
    const remaining = Math.ceil((expiresAt - Date.now()) / 1000);
    if (remaining <= 0) {
      this.locks.delete(key);
      return 0;
    }
    return remaining;
  }

  async reset(key: string): Promise<void> {
    this.windows.delete(key);
    this.locks.delete(key);
  }
}

class RedisAttemptStore implements AttemptStore {
  constructor(private readonly redis: Redis) {}

  async incrementWindow(key: string, windowSeconds: number): Promise<number> {
    const now = Date.now();
    const result = await this.redis
      .multi()
      .zremrangebyscore(key, 0, now - windowSeconds * 1000)
      .zadd(key, now, `${now}:${randomUUID()}`)
      .expire(key, windowSeconds)
      .zcard(key)
      .exec();
    const count = result?.[3]?.[1];
    return typeof count === 'number' ? count : Number(count ?? 0);
  }

  async getWindowCount(key: string, windowSeconds: number): Promise<number> {
    const now = Date.now();
    await this.redis.zremrangebyscore(key, 0, now - windowSeconds * 1000);
    return this.redis.zcard(key);
  }

  async setLock(key: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, '1', 'EX', ttlSeconds);
  }

  async getLockTtl(key: string): Promise<number> {
    const ttl = await this.redis.ttl(key);
    return ttl > 0 ? ttl : 0;
  }

  async reset(key: string): Promise<void> {
    await this.redis.del(key);
  }
}

const IP_WINDOW_SECONDS = 5 * 60;
const IP_FAILURE_LIMIT = 10;
const ACCOUNT_FAILURE_LIMIT = 5;
const ACCOUNT_LOCK_SECONDS = 15 * 60;

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * 登录限流与账号锁定（15-安全规范 §1）。
 * 生产配置 REDIS_URL 时使用 Redis 滑动窗口；Redis 不可用时降级为进程内计数并告警，
 * 避免数据库或 Redis 抖动导致登录入口完全不可用。
 */
@Injectable()
export class LoginAttemptService {
  private readonly logger = new Logger(LoginAttemptService.name);
  private readonly memory = new MemoryAttemptStore();
  private readonly redisStore: RedisAttemptStore | null;

  constructor() {
    if (!env.REDIS_URL) {
      this.redisStore = null;
      return;
    }
    const redis = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    redis.on('error', (error: Error) => {
      this.logger.warn({ error: error.message }, 'Redis 登录限流连接异常');
    });
    this.redisStore = new RedisAttemptStore(redis);
  }

  async assertAllowed(ip: string, username: string): Promise<void> {
    const accountKey = this.accountKey(username);
    const lockTtl = await this.run((store) => store.getLockTtl(accountKey));
    if (lockTtl > 0) {
      throw new AppException(
        ERROR_CODES.AUTH_RATE_LIMITED,
        '账号登录失败次数过多，请稍后再试',
        429,
        {
          retryAfterSeconds: lockTtl,
          scope: 'account',
        },
      );
    }

    const ipCount = await this.run((store) =>
      store.getWindowCount(this.ipKey(ip), IP_WINDOW_SECONDS),
    );
    if (ipCount >= IP_FAILURE_LIMIT) {
      throw new AppException(ERROR_CODES.AUTH_RATE_LIMITED, '登录尝试过于频繁，请稍后再试', 429, {
        retryAfterSeconds: IP_WINDOW_SECONDS,
        scope: 'ip',
      });
    }
  }

  async recordFailure(ip: string, username: string): Promise<void> {
    await this.run((store) => store.incrementWindow(this.ipKey(ip), IP_WINDOW_SECONDS));

    const accountKey = this.accountKey(username);
    const failures = await this.run((store) =>
      store.incrementWindow(accountKey, ACCOUNT_LOCK_SECONDS),
    );
    if (failures >= ACCOUNT_FAILURE_LIMIT) {
      await this.run((store) => store.setLock(accountKey, ACCOUNT_LOCK_SECONDS));
    }
  }

  async recordSuccess(username: string): Promise<void> {
    await this.run((store) => store.reset(this.accountKey(username)));
  }

  private ipKey(ip: string): string {
    return `atlas:login:ip:${digest(ip)}`;
  }

  private accountKey(username: string): string {
    return `atlas:login:account:${digest(username.trim().toLowerCase())}`;
  }

  private async run<T>(operation: (store: AttemptStore) => Promise<T>): Promise<T> {
    if (this.redisStore) {
      try {
        return await operation(this.redisStore);
      } catch (error) {
        this.logger.warn(
          { error: error instanceof Error ? error.message : String(error) },
          'Redis 登录限流不可用，降级为进程内计数',
        );
      }
    }
    return operation(this.memory);
  }
}
