import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { LicenseService } from './license.service';
import { importLicenseSchema, type ImportLicenseDto } from './system.operations.schemas';

@Controller('system/license')
export class LicenseController {
  constructor(@Inject(LicenseService) private readonly licenses: LicenseService) {}

  @Get()
  async status(@CurrentAuth() auth: AuthContext) {
    return this.licenses.getStatus(auth.tenant.id);
  }

  @Post()
  @HttpCode(200)
  async import(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(importLicenseSchema)) body: ImportLicenseDto,
  ) {
    return this.licenses.importLicense(auth, body.licenseKey);
  }
}
