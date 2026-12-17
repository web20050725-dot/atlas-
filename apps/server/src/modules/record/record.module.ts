import { forwardRef, Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IamModule } from '../iam/iam.module';
import { MetaModule } from '../meta/meta.module';
import { LicenseModule } from '../system/license.module';
import { FlowModule } from '../flow/flow.module';
import { RecordController } from './record.controller';
import { PublicFormsController } from './public-forms.controller';
import { PublicFormsService } from './public-forms.service';
import { RecordRepository } from './record.repository';
import { RecordService } from './record.service';

@Module({
  imports: [AuditModule, IamModule, MetaModule, LicenseModule, forwardRef(() => FlowModule)],
  controllers: [RecordController, PublicFormsController],
  providers: [RecordRepository, RecordService, PublicFormsService],
  exports: [RecordService, RecordRepository],
})
export class RecordModule {}
