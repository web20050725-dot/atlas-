import { forwardRef, Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IamModule } from '../iam/iam.module';
import { RecordModule } from '../record/record.module';
import { FlowAssigneeService } from './flow.assignee';
import { FlowController } from './flow.controller';
import { FlowRepository } from './flow.repository';
import { FlowService } from './flow.service';

@Module({
  imports: [AuditModule, IamModule, forwardRef(() => RecordModule)],
  controllers: [FlowController],
  providers: [FlowRepository, FlowAssigneeService, FlowService],
  exports: [FlowService, FlowRepository, FlowAssigneeService],
})
export class FlowModule {}
