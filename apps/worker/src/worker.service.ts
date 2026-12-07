import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { AutomationService } from '@atlas/server/dist/modules/automation/automation.service';
import { OutboxDispatcher } from '@atlas/server/dist/modules/automation/outbox.dispatcher';
import { BullQueueAdapter } from './bull.queue';

@Injectable()
export class WorkerRuntimeService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WorkerRuntimeService.name);
  private dispatchTimer?: NodeJS.Timeout;
  private periodicTimer?: NodeJS.Timeout;
  private dispatching = false;
  private periodicRunning = false;

  constructor(
    @Inject(OutboxDispatcher) private readonly outbox: OutboxDispatcher,
    @Inject(AutomationService) private readonly automation: AutomationService,
    @Inject(BullQueueAdapter) private readonly queue: BullQueueAdapter,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.start();
    this.dispatchTimer = setInterval(() => void this.dispatchOnce(), 1_000);
    this.periodicTimer = setInterval(() => void this.runPeriodic(), 60_000);
    await this.dispatchOnce();
    void this.runPeriodic();
    this.logger.log('worker 已启动：发件箱 1s、定时/超时扫描 60s');
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.dispatchTimer) clearInterval(this.dispatchTimer);
    if (this.periodicTimer) clearInterval(this.periodicTimer);
  }

  private async dispatchOnce(): Promise<void> {
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      const count = await this.outbox.dispatchPending(this.queue, 100);
      if (count > 0) this.logger.debug(`已投递 ${count} 条发件箱事件`);
    } catch (error) {
      this.logger.error(
        `发件箱投递失败：${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.dispatching = false;
    }
  }

  private async runPeriodic(): Promise<void> {
    if (this.periodicRunning) return;
    this.periodicRunning = true;
    try {
      const schedules = await this.automation.scanSchedules(new Date());
      if (schedules > 0) this.logger.log(`已生成 ${schedules} 条定时自动化事件`);
      await this.automation.scanFlowTimeouts();
    } catch (error) {
      this.logger.error(`周期任务失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.periodicRunning = false;
    }
  }
}
