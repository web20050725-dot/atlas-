import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ConfigModule } from '../config/config.module';
import { FlowModule } from '../flow/flow.module';
import { IamModule } from '../iam/iam.module';
import { KbModule } from '../kb/kb.module';
import { McpModule } from '../mcp/mcp.module';
import { MetaModule } from '../meta/meta.module';
import { RecordModule } from '../record/record.module';
import { ReportModule } from '../report/report.module';
import { TemplateModule } from '../template/template.module';
import { ActionService } from './action.service';
import { AgentChannelService } from './agent.channel.service';
import { ConfigAgentService } from './agent.config.service';
import { AgentActionRepository } from './agent.action.repository';
import { AgentController } from './agent.controller';
import { AgentRepository } from './agent.repository';
import { AgentToolExecutorService } from './agent-tool-executor.service';
import { AgentToolLoopService } from './agent-tool-loop.service';
import { AgentUiController, GuestSupportController } from './agent-ui.controller';
import { AgentUiService } from './agent-ui.service';
import { GuestSupportRepository } from './guest-support.repository';
import { GuestSupportService } from './guest-support.service';
import { GuideRepository } from './guide.repository';
import { GuideService } from './guide.service';
import { ModelModule } from './model.module';
import { QaService } from './qa.service';

@Module({
  imports: [
    AuditModule,
    ConfigModule,
    FlowModule,
    IamModule,
    KbModule,
    McpModule,
    MetaModule,
    ModelModule,
    RecordModule,
    ReportModule,
    TemplateModule,
  ],
  controllers: [AgentController, GuestSupportController, AgentUiController],
  providers: [
    AgentActionRepository,
    ActionService,
    AgentChannelService,
    AgentRepository,
    AgentToolExecutorService,
    AgentToolLoopService,
    AgentUiService,
    ConfigAgentService,
    GuestSupportRepository,
    GuestSupportService,
    GuideRepository,
    GuideService,
    QaService,
  ],
  exports: [
    ActionService,
    AgentChannelService,
    AgentToolExecutorService,
    AgentToolLoopService,
    AgentUiService,
    ConfigAgentService,
    GuestSupportService,
    GuideService,
    QaService,
    AgentRepository,
  ],
})
export class AgentModule {}
