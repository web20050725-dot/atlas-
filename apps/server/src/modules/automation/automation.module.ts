import { Module } from '@nestjs/common';
import { FlowModule } from '../flow/flow.module';
import { NotificationModule } from '../notify/notification.module';
import { PluginModule } from '../plugin/plugin.module';
import { RecordModule } from '../record/record.module';
import { AutomationController, AutomationWebhookController } from './automation.controller';
import { AutomationRepository } from './automation.repository';
import { AutomationService } from './automation.service';
import { OutboxDispatcher } from './outbox.dispatcher';

@Module({
  imports: [RecordModule, FlowModule, NotificationModule, PluginModule],
  controllers: [AutomationController, AutomationWebhookController],
  providers: [AutomationRepository, AutomationService, OutboxDispatcher],
  exports: [AutomationRepository, AutomationService, OutboxDispatcher],
})
export class AutomationModule {}
