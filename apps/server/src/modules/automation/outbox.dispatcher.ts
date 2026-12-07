import { Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { and, asc, inArray, isNull } from 'drizzle-orm';
import { domainEvents } from '../../common/db/schema/automation';

/** 队列适配器最小契约；worker 用 BullMQ 实现，测试可注入内存假队列。 */
export interface AutomationQueue {
  enqueue(eventId: string): Promise<void>;
}

@Injectable()
export class OutboxDispatcher {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * 将未分发的发件箱事件逐条投递到队列。
   * 先入队、后回写 dispatched_at：即使进程在两步之间崩溃，重复投递也会被
   * automation_runs 的唯一幂等键拦截，不会重复执行业务动作。
   */
  async dispatchPending(queue: AutomationQueue, limit = 50): Promise<number> {
    const events = await this.db
      .select({ id: domainEvents.id })
      .from(domainEvents)
      .where(isNull(domainEvents.dispatchedAt))
      .orderBy(asc(domainEvents.createdAt))
      .limit(limit);
    if (events.length === 0) return 0;

    const delivered: string[] = [];
    for (const event of events) {
      try {
        await queue.enqueue(event.id);
        delivered.push(event.id);
      } catch {
        // 队列暂不可用时保留事件未分发状态，下一轮继续。
        break;
      }
    }
    if (delivered.length > 0) {
      await this.db
        .update(domainEvents)
        .set({ dispatchedAt: new Date() })
        .where(and(isNull(domainEvents.dispatchedAt), inArray(domainEvents.id, delivered)));
    }
    return delivered.length;
  }
}
