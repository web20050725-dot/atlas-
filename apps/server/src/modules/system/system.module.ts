import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { OpenApiModule } from '../openapi/openapi.module';
import { KbModule } from '../kb/kb.module';
import { ModelModule } from '../agent/model.module';
import { SystemRepository } from './system.repository';
import { SystemController } from './system.controller';
import { SystemService } from './system.service';

@Module({
  imports: [AuthModule, AuditModule, OpenApiModule, ModelModule, KbModule],
  controllers: [SystemController],
  providers: [SystemService, SystemRepository],
})
export class SystemModule {}
