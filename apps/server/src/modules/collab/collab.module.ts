import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FileModule } from '../file/file.module';
import { CollabAnnouncementsService } from './collab-announcements.service';
import { CollabDocLibraryService } from './collab-doc-library.service';
import { CollabProjectsService } from './collab-projects.service';
import { CollabReportsService } from './collab-reports.service';
import { CollabSchedulesService } from './collab-schedules.service';
import { CollabController, PublicDocSharesController } from './collab.controller';

@Module({
  imports: [AuditModule, FileModule],
  controllers: [CollabController, PublicDocSharesController],
  providers: [
    CollabAnnouncementsService,
    CollabReportsService,
    CollabSchedulesService,
    CollabProjectsService,
    CollabDocLibraryService,
  ],
  exports: [CollabReportsService, CollabSchedulesService],
})
export class CollabModule {}