import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { KbModule } from '../kb/kb.module';
import { AgentController } from './agent.controller';
import { AgentRepository } from './agent.repository';
import { ModelModule } from './model.module';
import { QaService } from './qa.service';

@Module({
  imports: [AuditModule, KbModule, ModelModule],
  controllers: [AgentController],
  providers: [AgentRepository, QaService],
  exports: [QaService, AgentRepository],
})
export class AgentModule {}
