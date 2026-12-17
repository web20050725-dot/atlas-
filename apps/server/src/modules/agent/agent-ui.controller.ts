import { Body, Controller, Get, Inject, Param, Post, Put, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import {
  floatingBallConfigSchema,
  guestAskSchema,
  guestSupportConfigSchema,
  type FloatingBallConfigDto,
  type GuestAskDto,
  type GuestSupportConfigDto,
} from './agent.schemas';
import { AgentUiService } from './agent-ui.service';
import { GuestSupportService } from './guest-support.service';

function clientIp(request: FastifyRequest): string | null {
  const forwarded = request.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0];
  return (raw?.trim() || request.ip || '').slice(0, 64) || null;
}

@Controller()
export class GuestSupportController {
  constructor(@Inject(GuestSupportService) private readonly guestSupport: GuestSupportService) {}

  // ---------- 公开访客接口（免登录、免 CSRF，仅能访问已启用的公开客服） ----------

  @Public()
  @Get('public/guest-support/:shareKey')
  async publicConfig(@Param('shareKey') shareKey: string) {
    return this.guestSupport.getPublicConfig(shareKey);
  }

  @Public()
  @Post('public/guest-support/:shareKey/ask')
  async publicAsk(
    @Param('shareKey') shareKey: string,
    @Body(new ZodValidationPipe(guestAskSchema)) body: GuestAskDto,
    @Req() request: FastifyRequest,
  ) {
    return this.guestSupport.ask(shareKey, body, clientIp(request));
  }

  // ---------- 管理端配置接口 ----------

  @Get('agent/guest-support/config')
  async adminConfig(@CurrentAuth() auth: AuthContext) {
    return this.guestSupport.getAdminConfig(auth);
  }

  @Put('agent/guest-support/config')
  async updateConfig(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(guestSupportConfigSchema)) body: GuestSupportConfigDto,
  ) {
    return this.guestSupport.updateAdminConfig(auth, body);
  }

  @Post('agent/guest-support/rotate-key')
  async rotateKey(@CurrentAuth() auth: AuthContext) {
    return this.guestSupport.rotateKey(auth);
  }

  @Get('agent/guest-support/stats')
  async stats(@CurrentAuth() auth: AuthContext) {
    return this.guestSupport.stats(auth);
  }
}

@Controller('agent')
export class AgentUiController {
  constructor(@Inject(AgentUiService) private readonly ui: AgentUiService) {}

  @Get('floating-ball')
  async getFloatingBall(@CurrentAuth() auth: AuthContext) {
    return this.ui.getFloatingBall(auth);
  }

  @Put('floating-ball')
  async updateFloatingBall(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(floatingBallConfigSchema)) body: FloatingBallConfigDto,
  ) {
    return this.ui.updateFloatingBall(auth, body);
  }
}