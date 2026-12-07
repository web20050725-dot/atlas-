import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { ConfigModule } from '../config/config.module';
import { ApiKeyService } from './api-key.service';
import { OpenApiController } from './openapi.controller';
import { OpenApiGuard } from './openapi.guard';

@Module({
  imports: [AuditModule, AuthModule, ConfigModule],
  controllers: [OpenApiController],
  providers: [ApiKeyService, OpenApiGuard],
  exports: [ApiKeyService],
})
export class OpenApiModule {}
