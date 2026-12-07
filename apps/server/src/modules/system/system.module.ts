import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { OpenApiModule } from '../openapi/openapi.module';
import { SystemController } from './system.controller';
import { SystemService } from './system.service';

@Module({
  imports: [AuthModule, AuditModule, OpenApiModule],
  controllers: [SystemController],
  providers: [SystemService],
})
export class SystemModule {}
