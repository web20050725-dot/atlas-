import { forwardRef, Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IamModule } from '../iam/iam.module';
import { MetaModule } from '../meta/meta.module';
import { LicenseModule } from '../system/license.module';
import { FlowModule } from '../flow/flow.module';
import { RecordController } from './record.controller';
import { RecordRepository } from './record.repository';
import { RecordService } from './record.service';

@Module({
  imports: [AuditModule, IamModule, MetaModule, LicenseModule, forwardRef(() => FlowModule)],
  controllers: [RecordController],
  providers: [RecordRepository, RecordService],
  exports: [RecordService, RecordRepository],
})
export class RecordModule {}
