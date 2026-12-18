import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import {
  crmDuplicateCheckSchema,
  crmLeadConvertSchema,
  crmReleaseSchema,
  type CrmDuplicateCheckInput,
  type CrmLeadConvertInput,
  type CrmReleaseInput,
} from './crm.schemas';
import { CrmService } from './crm.service';

@Controller('plugins/plugin_crm')
export class CrmController {
  constructor(@Inject(CrmService) private readonly crm: CrmService) {}

  @Get('summary')
  async summary(@CurrentAuth() auth: AuthContext) {
    return this.crm.summary(auth);
  }

  @Get('public-pool')
  async publicPool(@CurrentAuth() auth: AuthContext) {
    return this.crm.publicPool(auth);
  }

  @Post('duplicates/check')
  @HttpCode(200)
  async checkDuplicates(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(crmDuplicateCheckSchema)) body: CrmDuplicateCheckInput,
  ) {
    return this.crm.checkDuplicates(auth, body);
  }

  @Post('customers/:id/claim')
  @HttpCode(200)
  async claim(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.crm.claim(auth, id);
  }

  @Post('customers/:id/release')
  @HttpCode(200)
  async release(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(crmReleaseSchema)) body: CrmReleaseInput,
  ) {
    return this.crm.release(auth, id, body.reason);
  }

  @Post('leads/:id/convert')
  @HttpCode(200)
  async convertLead(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(crmLeadConvertSchema)) body: CrmLeadConvertInput,
  ) {
    return this.crm.convertLead(auth, id, body);
  }

  @Get('performance')
  async performance(@CurrentAuth() auth: AuthContext) {
    return this.crm.performance(auth);
  }
}