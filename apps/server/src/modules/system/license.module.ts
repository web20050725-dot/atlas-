import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { LicenseController } from './license.controller';
import { ATLAS_LICENSE_PUBLIC_KEY, LICENSE_PUBLIC_KEY_TOKEN } from './license.crypto';
import { LicenseService } from './license.service';

@Module({
  imports: [AuditModule],
  controllers: [LicenseController],
  providers: [
    LicenseService,
    { provide: LICENSE_PUBLIC_KEY_TOKEN, useValue: ATLAS_LICENSE_PUBLIC_KEY },
  ],
  exports: [LicenseService],
})
export class LicenseModule {}
