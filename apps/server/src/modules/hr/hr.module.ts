import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IamModule } from '../iam/iam.module';
import { RecordModule } from '../record/record.module';
import { HrController } from './hr.controller';
import { HrService } from './hr.service';

@Module({
  imports: [AuditModule, IamModule, RecordModule],
  controllers: [HrController],
  providers: [HrService],
  exports: [HrService],
})
export class HrModule {}