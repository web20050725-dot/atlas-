import { Module } from '@nestjs/common';
import { AppModule } from '@atlas/server/dist/app.module';
import { AgentModule } from '@atlas/server/dist/modules/agent/agent.module';
import { AutomationModule } from '@atlas/server/dist/modules/automation/automation.module';
import { CollabModule } from '@atlas/server/dist/modules/collab/collab.module';
import { CrmModule } from '@atlas/server/dist/modules/crm/crm.module';
import { KbModule } from '@atlas/server/dist/modules/kb/kb.module';
import { NotificationModule } from '@atlas/server/dist/modules/notify/notification.module';
import { SystemModule } from '@atlas/server/dist/modules/system/system.module';
import { KbWorkerAdapter } from './kb.queue';
import { BullQueueAdapter } from './bull.queue';
import { WorkerRuntimeService } from './worker.service';

@Module({
  imports: [
    AppModule,
    AgentModule,
    AutomationModule,
    CollabModule,
    CrmModule,
    NotificationModule,
    KbModule,
    SystemModule,
  ],
  providers: [BullQueueAdapter, KbWorkerAdapter, WorkerRuntimeService],
})
export class WorkerModule {}
