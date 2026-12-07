import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module';
import { MetaModule } from '../meta/meta.module';
import { ReportController } from './report.controller';
import { ReportRepository } from './report.repository';
import { ReportService } from './report.service';

@Module({
  imports: [IamModule, MetaModule],
  controllers: [ReportController],
  providers: [ReportRepository, ReportService],
  exports: [ReportService],
})
export class ReportModule {}
