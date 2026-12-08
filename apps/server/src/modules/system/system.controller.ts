import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../../common/auth/public.decorator';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { ApiKeyService } from '../openapi/api-key.service';
import { SystemService } from './system.service';
import {
  bootstrapRequestSchema,
  createApiKeySchema,
  type BootstrapInputDto,
  type CreateApiKeyDto,
} from './system.schemas';
import { modelSettingsSchema, type ModelSettingsDto } from './system.settings.schemas';

@Controller('system')
export class SystemController {
  constructor(
    @Inject(SystemService) private readonly systemService: SystemService,
    @Inject(ApiKeyService) private readonly apiKeyService: ApiKeyService,
  ) {}

  @Public()
  @Get('bootstrap-status')
  async bootstrapStatus() {
    return this.systemService.getBootstrapStatus();
  }

  @Public()
  @Post('bootstrap')
  @HttpCode(200)
  async bootstrap(
    @Body(new ZodValidationPipe(bootstrapRequestSchema)) body: BootstrapInputDto,
    @Req() request: FastifyRequest,
  ) {
    const userAgent = request.headers['user-agent'];
    return this.systemService.bootstrap(
      {
        companyName: body.companyName,
        adminUsername: body.adminUsername,
        adminName: body.adminName,
        adminPassword: body.adminPassword,
      },
      {
        ip: request.ip,
        deviceInfo: typeof userAgent === 'string' ? userAgent.slice(0, 500) : undefined,
        traceId: request.traceId,
        clientType: 'web',
      },
    );
  }

  @Get('settings/:category')
  async getSettings(@CurrentAuth() auth: AuthContext, @Param('category') category: string) {
    return this.systemService.getSettings(auth, category);
  }

  @Put('settings/model')
  async updateModelSettings(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(modelSettingsSchema)) body: ModelSettingsDto,
  ) {
    return this.systemService.updateModelSettings(auth, body);
  }

  @Post('settings/model/test')
  @HttpCode(200)
  async testModel(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(modelSettingsSchema.optional())) body?: ModelSettingsDto,
  ) {
    return this.systemService.testModel(
      auth,
      body
        ? {
            baseUrl: body.baseUrl,
            chatModel: body.chatModel,
            timeoutMs: body.timeoutMs,
            apiKey: body.apiKey,
          }
        : undefined,
    );
  }

  @Get('api-keys')
  async apiKeys(@CurrentAuth() auth: AuthContext) {
    return { items: await this.apiKeyService.list(auth) };
  }

  @Post('api-keys')
  @HttpCode(201)
  async createApiKey(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createApiKeySchema)) body: CreateApiKeyDto,
  ) {
    return this.apiKeyService.create(auth, body);
  }

  @Delete('api-keys/:id')
  async revokeApiKey(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.apiKeyService.revoke(auth, id);
  }
}
