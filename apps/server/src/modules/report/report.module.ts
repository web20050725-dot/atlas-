import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module';
import { MetaModule } from '../meta/meta.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { ReportController } from './report.controller';
import { ReportRepository } from './report.repository';
import { ReportService } from './report.service';

@Module({
  imports: [IamModule, MetaModule],
  controllers: [ReportController, DashboardController],
  providers: [ReportRepository, ReportService, DashboardService],
  exports: [ReportService],
})
export class ReportModule {}
