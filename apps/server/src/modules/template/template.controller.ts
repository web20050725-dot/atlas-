import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import {
  templateInstallSchema,
  templateUninstallSchema,
  templateUpgradeSchema,
  type TemplateInstallInput,
  type TemplateUninstallInput,
  type TemplateUpgradeInput,
} from './template.schemas';
import { TemplateService } from './template.service';

@Controller('templates')
export class TemplateController {
  constructor(@Inject(TemplateService) private readonly templates: TemplateService) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    return this.templates.list(auth);
  }

  @Post(':code/install')
  @HttpCode(201)
  async install(
    @CurrentAuth() auth: AuthContext,
    @Param('code') code: string,
    @Body(new ZodValidationPipe(templateInstallSchema)) body: TemplateInstallInput,
  ) {
    return this.templates.install(auth, code, body);
  }

  @Post(':code/upgrade')
  @HttpCode(201)
  async upgrade(
    @CurrentAuth() auth: AuthContext,
    @Param('code') code: string,
    @Body(new ZodValidationPipe(templateUpgradeSchema)) body: TemplateUpgradeInput,
  ) {
    return this.templates.upgrade(auth, code, body);
  }

  @Post(':code/uninstall')
  @HttpCode(201)
  async uninstall(
    @CurrentAuth() auth: AuthContext,
    @Param('code') code: string,
    @Body(new ZodValidationPipe(templateUninstallSchema)) body: TemplateUninstallInput,
  ) {
    return this.templates.uninstall(auth, code, body);
  }
}
