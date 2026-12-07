import { Body, Controller, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { ConfigService } from '../config/config.service';
import { createChangesetSchema, type CreateChangesetInput } from '../config/config.schemas';
import { OpenApiGuard } from './openapi.guard';
import { ApiKeyService } from './api-key.service';

@Public()
@UseGuards(OpenApiGuard)
@Controller('open')
export class OpenApiController {
  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(ApiKeyService) private readonly apiKeys: ApiKeyService,
  ) {}

  @Post('changesets')
  @HttpCode(200)
  async proposeChangeset(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createChangesetSchema)) body: CreateChangesetInput,
    @Req() request: FastifyRequest,
  ) {
    const key = await this.apiKeys.findByApiKeyId(
      auth.tenant.id,
      (request as FastifyRequest & { apiKeyId?: string }).apiKeyId ?? '',
    );
    if (!key?.allowedScopes.includes('changesets:propose')) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, 'API Key 未授权 changesets:propose', 403);
    }
    // source 与 autoApply 均由服务端强制派生/忽略。
    return this.configService.create(auth, { ...body, autoApply: false }, 'api');
  }
}
