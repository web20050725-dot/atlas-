import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { MetaService } from './meta.service';
import {
  objectListQuerySchema,
  savePersonalViewSchema,
  saveSearchSchemeSchema,
  type SavePersonalViewInput,
  type SaveSearchSchemeInput,
} from './meta.schemas';

@Controller('meta')
export class MetaController {
  constructor(@Inject(MetaService) private readonly metaService: MetaService) {}

  @Get('objects')
  async listObjects(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(objectListQuerySchema)) query: { includeArchived: boolean },
  ) {
    return this.metaService.listObjects(auth, query.includeArchived);
  }

  @Get('objects/:code')
  async getObject(@CurrentAuth() auth: AuthContext, @Param('code') code: string) {
    return this.metaService.getObject(auth, code);
  }

  @Get('objects/:code/views')
  async listViews(@CurrentAuth() auth: AuthContext, @Param('code') code: string) {
    return this.metaService.listViews(auth, code);
  }

  @Post('objects/:code/views')
  @HttpCode(200)
  async saveView(
    @CurrentAuth() auth: AuthContext,
    @Param('code') code: string,
    @Body(new ZodValidationPipe(savePersonalViewSchema)) body: SavePersonalViewInput,
  ) {
    return this.metaService.savePersonalView(auth, code, body);
  }

  @Get('objects/:code/search-schemes')
  async listSearchSchemes(@CurrentAuth() auth: AuthContext, @Param('code') code: string) {
    return this.metaService.listSearchSchemes(auth, code);
  }

  @Post('objects/:code/search-schemes')
  @HttpCode(200)
  async saveSearchScheme(
    @CurrentAuth() auth: AuthContext,
    @Param('code') code: string,
    @Body(new ZodValidationPipe(saveSearchSchemeSchema)) body: SaveSearchSchemeInput,
  ) {
    return this.metaService.saveSearchScheme(auth, code, body);
  }

  @Delete('objects/:code/search-schemes/:schemeCode')
  async deleteSearchScheme(
    @CurrentAuth() auth: AuthContext,
    @Param('code') code: string,
    @Param('schemeCode') schemeCode: string,
  ) {
    return this.metaService.deleteSearchScheme(auth, code, schemeCode);
  }
}
