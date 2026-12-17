import { Module } from '@nestjs/common';
import { ModelModule } from '../agent/model.module';
import { AuditModule } from '../audit/audit.module';
import { FileModule } from '../file/file.module';
import { KbController } from './kb.controller';
import { KbEvalRepository } from './kb-eval.repository';
import { KbEvalService } from './kb-eval.service';
import { DefaultKbOcrRunner, KB_OCR_RUNNER } from './kb.ocr';
import { KbOcrQueue, KbQueue } from './kb.queue';
import { KbRepository } from './kb.repository';
import { KbService } from './kb.service';

@Module({
  imports: [AuditModule, FileModule, ModelModule],
  controllers: [KbController],
  providers: [
    KbRepository,
    KbEvalRepository,
    KbEvalService,
    KbService,
    KbQueue,
    KbOcrQueue,
    { provide: KB_OCR_RUNNER, useClass: DefaultKbOcrRunner },
  ],
  exports: [KbService, KbRepository, KbOcrQueue],
})
export class KbModule {}
