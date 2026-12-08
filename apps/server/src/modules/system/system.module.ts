import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FileModule } from '../file/file.module';
import { ConfigModule } from '../config/config.module';
import { AuthModule } from '../auth/auth.module';
import { OpenApiModule } from '../openapi/openapi.module';
import { KbModule } from '../kb/kb.module';
import { LicenseModule } from './license.module';
import { ModelModule } from '../agent/model.module';
import { SystemRepository } from './system.repository';
import { SystemController } from './system.controller';
import { SystemOperationsController } from './system.operations.controller';
import { BackupService } from './backup.service';
import { MonitorService } from './monitor.service';
import { UPGRADE_AGENT_TOKEN, UpgradeAgentClient, UpgradeService } from './upgrade.service';
import { SystemService } from './system.service';

@Module({
  imports: [
    FileModule,
    ConfigModule,
    AuthModule,
    AuditModule,
    LicenseModule,
    OpenApiModule,
    ModelModule,
    KbModule,
  ],
  controllers: [SystemController, SystemOperationsController],
  providers: [
    SystemService,
    SystemRepository,
    BackupService,
    MonitorService,
    UpgradeService,
    { provide: UPGRADE_AGENT_TOKEN, useClass: UpgradeAgentClient },
  ],
  exports: [BackupService],
})
export class SystemModule {}
