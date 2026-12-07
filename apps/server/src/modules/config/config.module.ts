import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ConfigBroadcastService } from './config.broadcast';
import { ConfigController } from './config.controller';
import { ConfigExecutor } from './config.executor';
import { ConfigRepository } from './config.repository';
import { ConfigService } from './config.service';

@Module({
  imports: [AuditModule],
  controllers: [ConfigController],
  providers: [ConfigRepository, ConfigExecutor, ConfigBroadcastService, ConfigService],
  exports: [ConfigRepository, ConfigService],
})
export class ConfigModule {}
