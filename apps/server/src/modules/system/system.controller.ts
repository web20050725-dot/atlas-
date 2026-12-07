import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../../common/auth/public.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { SystemService } from './system.service';
import { bootstrapRequestSchema, type BootstrapInputDto } from './system.schemas';

@Controller('system')
export class SystemController {
  constructor(@Inject(SystemService) private readonly systemService: SystemService) {}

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
}
