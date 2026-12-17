import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Public } from '../../common/auth/public.decorator';
import type { AuthContext } from '../auth/auth.types';
import { PublicFormsService } from './public-forms.service';

function clientIp(request: FastifyRequest): string | null {
  const forwarded = request.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0];
  return (raw?.trim() || request.ip || '').slice(0, 64) || null;
}

@Controller()
export class PublicFormsController {
  constructor(@Inject(PublicFormsService) private readonly forms: PublicFormsService) {}

  @Public()
  @Get('public/forms/:shareKey')
  async publicConfig(@Param('shareKey') shareKey: string) {
    return this.forms.getPublicConfig(shareKey);
  }

  @Public()
  @Post('public/forms/:shareKey/submit')
  @HttpCode(200)
  async publicSubmit(
    @Param('shareKey') shareKey: string,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ) {
    return this.forms.submit(shareKey, body, clientIp(request));
  }

  @Get('meta/public-forms')
  async list(@CurrentAuth() auth: AuthContext) {
    return this.forms.listAdmin(auth);
  }

  @Get('meta/public-forms/:code')
  async detail(@CurrentAuth() auth: AuthContext, @Param('code') code: string) {
    return this.forms.getAdmin(auth, code);
  }
}