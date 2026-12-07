import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { ConfigService } from './config.service';
import {
  applyChangesetSchema,
  changesetListQuerySchema,
  configImportSchema,
  createChangesetSchema,
  rejectChangesetSchema,
  type ChangesetListQueryInput,
  type ConfigImportInput,
  type CreateChangesetInput,
} from './config.schemas';

@Controller('config')
export class ConfigController {
  constructor(@Inject(ConfigService) private readonly configService: ConfigService) {}

  @Get('versions')
  async versions(@CurrentAuth() auth: AuthContext) {
    return this.configService.listVersions(auth);
  }

  @Get('changesets')
  async changesets(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(changesetListQuerySchema)) query: ChangesetListQueryInput,
  ) {
    return this.configService.listChangesets(auth, query);
  }

  @Post('changesets')
  @HttpCode(201)
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createChangesetSchema)) body: CreateChangesetInput,
  ) {
    return this.configService.create(auth, body, 'ui');
  }

  @Get('changesets/:id')
  async changeset(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.configService.getChangeset(auth, id);
  }

  @Post('changesets/:id/apply')
  @HttpCode(200)
  async apply(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(applyChangesetSchema))
    body: { confirmHighRisk: boolean },
  ) {
    return this.configService.applyChangeset(auth, id, body.confirmHighRisk);
  }

  @Post('changesets/:id/reject')
  @HttpCode(200)
  async reject(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(rejectChangesetSchema)) body: { reason?: string },
  ) {
    return this.configService.reject(auth, id, body.reason);
  }

  @Post('versions/:version/rollback')
  @HttpCode(201)
  async rollback(
    @CurrentAuth() auth: AuthContext,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.configService.rollback(auth, version);
  }

  @Get('export')
  async export(@CurrentAuth() auth: AuthContext) {
    return this.configService.exportConfig(auth);
  }

  @Post('import')
  @HttpCode(201)
  async import(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(configImportSchema)) body: ConfigImportInput,
  ) {
    return this.configService.importConfig(auth, body);
  }
}
