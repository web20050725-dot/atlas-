import { Module } from '@nestjs/common';
import { ModelModule } from '../agent/model.module';
import { AuditModule } from '../audit/audit.module';
import { FileModule } from '../file/file.module';
import { KbController } from './kb.controller';
import { KbQueue } from './kb.queue';
import { KbRepository } from './kb.repository';
import { KbService } from './kb.service';

@Module({
  imports: [AuditModule, FileModule, ModelModule],
  controllers: [KbController],
  providers: [KbRepository, KbService, KbQueue],
  exports: [KbService, KbRepository],
})
export class KbModule {}
