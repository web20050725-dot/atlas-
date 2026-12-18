import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { AutomationService } from '@atlas/server/dist/modules/automation/automation.service';
import { OutboxDispatcher } from '@atlas/server/dist/modules/automation/outbox.dispatcher';
import { NotificationService } from '@atlas/server/dist/modules/notify/notification.service';
import { GuideService } from '@atlas/server/dist/modules/agent/guide.service';
import { CollabReportsService } from '@atlas/server/dist/modules/collab/collab-reports.service';
import { CollabSchedulesService } from '@atlas/server/dist/modules/collab/collab-schedules.service';
import { CrmService } from '@atlas/server/dist/modules/crm/crm.service';
import { BackupService } from '@atlas/server/dist/modules/system/backup.service';
import { BullQueueAdapter } from './bull.queue';
import { KbWorkerAdapter } from './kb.queue';

@Injectable()
export class WorkerRuntimeService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WorkerRuntimeService.name);
  private dispatchTimer?: NodeJS.Timeout;
  private periodicTimer?: NodeJS.Timeout;
  private dispatching = false;
  private periodicRunning = false;
  private lastGuideScan = 0;

  constructor(
    @Inject(OutboxDispatcher) private readonly outbox: OutboxDispatcher,
    @Inject(AutomationService) private readonly automation: AutomationService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
    @Inject(GuideService) private readonly guides: GuideService,
    @Inject(BullQueueAdapter) private readonly queue: BullQueueAdapter,
    @Inject(KbWorkerAdapter) private readonly kbQueue: KbWorkerAdapter,
    @Inject(BackupService) private readonly backups: BackupService,
    @Inject(CollabReportsService) private readonly collabReports: CollabReportsService,
    @Inject(CollabSchedulesService) private readonly collabSchedules: CollabSchedulesService,
    @Inject(CrmService) private readonly crm: CrmService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.start();
    await this.kbQueue.start();
    this.dispatchTimer = setInterval(() => void this.dispatchOnce(), 1_000);
    this.periodicTimer = setInterval(() => void this.runPeriodic(), 60_000);
    await this.dispatchOnce();
    void this.runPeriodic();
    this.logger.log('worker 已启动：发件箱 1s、定时/超时/通知到期扫描 60s');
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
      const delivered = await this.notifications.deliverDue(new Date());
      if (delivered > 0) this.logger.log(`已处理 ${delivered} 条到期通知投递`);
      const backups = await this.backups.runDue(new Date());
      if (backups > 0) this.logger.log(`已生成 ${backups} 份自动备份`);
      const scheduleReminders = await this.collabSchedules.scanScheduleReminders(new Date());
      if (scheduleReminders > 0) this.logger.log(`已发送 ${scheduleReminders} 条日程提醒`);
      const reportReminders = await this.collabReports.scanMissingReportReminders(new Date());
      if (reportReminders > 0) this.logger.log(`已发送 ${reportReminders} 条未交日报提醒`);
      const recycledCustomers = await this.crm.scanPublicPoolRecycle(new Date());
      if (recycledCustomers > 0) this.logger.log(`已自动回收 ${recycledCustomers} 个超期未跟进客户`);
      const followupReminders = await this.crm.scanFollowupReminders(new Date());
      if (followupReminders > 0) this.logger.log(`已发送 ${followupReminders} 条客户跟进提醒`);
      if (Date.now() - this.lastGuideScan >= 6 * 60 * 60 * 1_000) {
        const suggestions = await this.guides.scanAllTenants();
        this.lastGuideScan = Date.now();
        if (suggestions > 0) this.logger.log(`已写入 ${suggestions} 条配置优化建议`);
      }
    } catch (error) {
      this.logger.error(`周期任务失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.periodicRunning = false;
    }
  }
}
