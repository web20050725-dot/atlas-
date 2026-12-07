import { Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { TemplateController } from './template.controller';
import { TemplateRepository } from './template.repository';
import { TemplateService } from './template.service';

@Module({
  imports: [ConfigModule],
  controllers: [TemplateController],
  providers: [TemplateRepository, TemplateService],
  exports: [TemplateService],
})
export class TemplateModule {}
