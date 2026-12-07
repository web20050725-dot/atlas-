import { Module } from '@nestjs/common';
import { AppModule } from '@atlas/server/dist/app.module';
import { AutomationModule } from '@atlas/server/dist/modules/automation/automation.module';
import { NotificationModule } from '@atlas/server/dist/modules/notify/notification.module';
import { BullQueueAdapter } from './bull.queue';
import { WorkerRuntimeService } from './worker.service';

@Module({
  imports: [AppModule, AutomationModule, NotificationModule],
  providers: [BullQueueAdapter, WorkerRuntimeService],
})
export class WorkerModule {}
