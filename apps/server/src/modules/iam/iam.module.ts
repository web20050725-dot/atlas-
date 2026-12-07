import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IamController } from './iam.controller';
import { IamRepository } from './iam.repository';
import { IamService } from './iam.service';

@Module({
  imports: [AuditModule],
  controllers: [IamController],
  providers: [IamRepository, IamService],
  exports: [IamRepository, IamService],
})
export class IamModule {}
