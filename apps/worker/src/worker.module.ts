import { Module } from '@nestjs/common';
import { AppModule } from '@atlas/server/dist/app.module';
import { AutomationModule } from '@atlas/server/dist/modules/automation/automation.module';
import { BullQueueAdapter } from './bull.queue';
import { WorkerRuntimeService } from './worker.service';

@Module({
  imports: [AppModule, AutomationModule],
  providers: [BullQueueAdapter, WorkerRuntimeService],
})
export class WorkerModule {}
