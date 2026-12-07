import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { OrgController } from './org.controller';
import { OrgRepository } from './org.repository';
import { OrgService } from './org.service';

@Module({
  imports: [AuditModule],
  controllers: [OrgController],
  providers: [OrgRepository, OrgService],
  exports: [OrgRepository, OrgService],
})
export class OrgModule {}
