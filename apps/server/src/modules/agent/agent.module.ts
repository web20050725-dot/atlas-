import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FlowModule } from '../flow/flow.module';
import { IamModule } from '../iam/iam.module';
import { KbModule } from '../kb/kb.module';
import { MetaModule } from '../meta/meta.module';
import { RecordModule } from '../record/record.module';
import { ReportModule } from '../report/report.module';
import { ActionService } from './action.service';
import { AgentActionRepository } from './agent.action.repository';
import { AgentController } from './agent.controller';
import { AgentRepository } from './agent.repository';
import { ModelModule } from './model.module';
import { QaService } from './qa.service';

@Module({
  imports: [
    AuditModule,
    FlowModule,
    IamModule,
    KbModule,
    MetaModule,
    ModelModule,
    RecordModule,
    ReportModule,
  ],
  controllers: [AgentController],
  providers: [AgentActionRepository, ActionService, AgentRepository, QaService],
  exports: [ActionService, QaService, AgentRepository],
})
export class AgentModule {}
