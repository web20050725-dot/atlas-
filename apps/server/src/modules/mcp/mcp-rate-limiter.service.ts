import { Injectable } from '@nestjs/common';

interface WindowCounter {
  windowStart: number;
  count: number;
}

/**
 * MCP 限流计数器（固定 1 分钟窗口）。
 * 单机安装使用进程内计数，满足开箱即用；多实例部署可按同接口切换 Redis 计数。
 */
@Injectable()
export class McpRateLimiterService {
  private readonly counters = new Map<string, WindowCounter>();

  consume(
    scope: string,
    limitPerMinute: number,
    now = Date.now(),
    cost = 1,
  ): {
    allowed: boolean;
    count: number;
    remaining: number;
    retryAfterSec: number;
  } {
    const step = Math.max(1, Math.floor(cost));
    const windowStart = Math.floor(now / 60_000) * 60_000;
    const current = this.counters.get(scope);
    const entry: WindowCounter =
      !current || current.windowStart !== windowStart ? { windowStart, count: 0 } : current;
    if (entry.count + step > limitPerMinute) {
      this.counters.set(scope, entry);
      return {
        allowed: false,
        count: entry.count,
        remaining: Math.max(0, limitPerMinute - entry.count),
        retryAfterSec: Math.max(1, Math.ceil((windowStart + 60_000 - now) / 1000)),
      };
    }
    entry.count += step;
    this.counters.set(scope, entry);
    if (this.counters.size > 5_000) {
      for (const [key, value] of this.counters) {
        if (now - value.windowStart > 120_000) this.counters.delete(key);
      }
    }
    return {
      allowed: true,
      count: entry.count,
      remaining: Math.max(0, limitPerMinute - entry.count),
      retryAfterSec: 0,
    };
  }

  /** 当前分钟窗口计数，供管理端状态页与测试断言使用。 */
  peek(scope: string, now = Date.now()): number {
    const windowStart = Math.floor(now / 60_000) * 60_000;
    const current = this.counters.get(scope);
    return current && current.windowStart === windowStart ? current.count : 0;
  }
}
