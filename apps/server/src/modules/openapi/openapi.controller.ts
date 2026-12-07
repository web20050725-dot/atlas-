import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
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
import { RecordService } from '../record/record.service';
import {
  recordCreateSchema,
  recordQuerySchema,
  recordUpdateSchema,
  type RecordCreateInput,
  type RecordQueryInput,
  type RecordUpdateInput,
} from '../record/record.schemas';

@Public()
@UseGuards(OpenApiGuard)
@Controller('open')
export class OpenApiController {
  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(ApiKeyService) private readonly apiKeys: ApiKeyService,
    @Inject(RecordService) private readonly recordService: RecordService,
  ) {}

  @Post('changesets')
  @HttpCode(200)
  async proposeChangeset(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createChangesetSchema)) body: CreateChangesetInput,
    @Req() request: FastifyRequest,
  ) {
    await this.assertScope(auth, request, 'changesets:propose');
    // source 与 autoApply 均由服务端强制派生/忽略。
    return this.configService.create(auth, { ...body, autoApply: false }, 'api');
  }

  @Post('records/:objectCode/query')
  @HttpCode(200)
  async queryRecords(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Body(new ZodValidationPipe(recordQuerySchema)) body: RecordQueryInput,
    @Req() request: FastifyRequest,
  ) {
    await this.assertScope(auth, request, 'records:read');
    return this.recordService.query(auth, objectCode, body);
  }

  @Post('records/:objectCode')
  @HttpCode(201)
  async createRecord(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Body(new ZodValidationPipe(recordCreateSchema)) body: RecordCreateInput,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    await this.assertScope(auth, request, 'records:write');
    const apiKeyId = (request as FastifyRequest & { apiKeyId?: string }).apiKeyId ?? '';
    return this.recordService.createIdempotent(auth, objectCode, body, apiKeyId, idempotencyKey);
  }

  @Patch('records/:objectCode/:id')
  async updateRecord(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(recordUpdateSchema)) body: RecordUpdateInput,
    @Req() request: FastifyRequest,
  ) {
    await this.assertScope(auth, request, 'records:write');
    return this.recordService.update(auth, objectCode, id, body);
  }

  private async assertScope(
    auth: AuthContext,
    request: FastifyRequest,
    scope: string,
  ): Promise<void> {
    const key = await this.apiKeys.findByApiKeyId(
      auth.tenant.id,
      (request as FastifyRequest & { apiKeyId?: string }).apiKeyId ?? '',
    );
    if (!key?.allowedScopes.includes(scope)) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, `API Key 未授权 ${scope}`, 403);
    }
  }
}
