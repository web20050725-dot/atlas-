import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ConfigModule } from '../config/config.module';
import { CrmModule } from '../crm/crm.module';
import { HrModule } from '../hr/hr.module';
import { InventoryService } from './inventory.service';
import { PluginController } from './plugin.controller';
import { PluginRegistry } from './plugin.registry';
import { PluginRepository } from './plugin.repository';
import { PluginService } from './plugin.service';

@Module({
  imports: [ConfigModule, AuditModule, CrmModule, HrModule],
  controllers: [PluginController],
  providers: [PluginRegistry, PluginRepository, PluginService, InventoryService],
  exports: [PluginService, InventoryService],
})
export class PluginModule {}
