import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../../common/auth/public.decorator';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { setSessionCookies } from '../auth/auth.cookies';
import type { AuthContext } from '../auth/auth.types';
import { ChannelService } from './channel.service';
import { ChannelLinkService } from './channel-link.service';
import {
  channelBindCancelSchema,
  channelBindStatusQuerySchema,
  channelBindVerifySchema,
  channelCallbackParamsSchema,
  type ChannelBindCancelInput,
  type ChannelBindStatusQuery,
  type ChannelBindVerifyInput,
} from './channel.schemas';

@Controller('channels')
export class ChannelController {
  constructor(
    @Inject(ChannelService) private readonly channels: ChannelService,
    @Inject(ChannelLinkService) private readonly links: ChannelLinkService,
  ) {}

  @Get('status')
  async status(@CurrentAuth() auth: AuthContext) {
    return this.channels.getStatus(auth);
  }

  @Post('clawbot/bind/start')
  @HttpCode(201)
  async startBind(@CurrentAuth() auth: AuthContext) {
    return this.channels.startBind(auth);
  }

  @Get('clawbot/bind/status')
  async bindStatus(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(channelBindStatusQuerySchema)) query: ChannelBindStatusQuery,
  ) {
    return this.channels.getBindStatus(auth, query.sessionId);
  }

  @Post('clawbot/bind/verify')
  @Public()
  @HttpCode(200)
  async verifyBind(
    @Body(new ZodValidationPipe(channelBindVerifySchema)) body: ChannelBindVerifyInput,
    @Req() request: FastifyRequest,
    @Headers('x-trace-id') traceId?: string,
  ) {
    return this.channels.verifyBind({
      ...body,
      ip: request.ip,
      traceId: traceId?.trim() || undefined,
    });
  }

  @Post('clawbot/bind/cancel')
  @HttpCode(200)
  async cancelBind(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(channelBindCancelSchema)) body: ChannelBindCancelInput,
  ) {
    return this.channels.cancelBind(auth, body.sessionId);
  }

  /**
   * OpenClaw 迷你桥内网回调。
   *
   * 公网不可直接暴露；由反向代理限制来源网段，并使用 HMAC + 5 分钟时间窗防重放。
   */
  @Post('callback/:channelType')
  @Public()
  @HttpCode(202)
  async callback(
    @Param(new ZodValidationPipe(channelCallbackParamsSchema))
    params: { channelType: string },
    @Body() body: unknown,
    @Headers('x-atlas-signature') signature: string | undefined,
    @Headers('x-atlas-timestamp') timestamp: string | undefined,
    @Req() request: FastifyRequest,
    @Headers('x-trace-id') traceId?: string,
  ) {
    return this.channels.handleCallback({
      channelType: params.channelType,
      body,
      signature,
      timestamp,
      ip: request.ip,
      traceId: traceId?.trim() || undefined,
    });
  }

  /** 一次性 H5 短链：换取 h5 会话后 302 到 H5 页面。 */
  @Get('h5/:token')
  @Public()
  async openH5(
    @Param('token') token: string,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
    @Headers('x-trace-id') traceId?: string,
  ) {
    const resolved = await this.links.resolve(token, {
      ip: request.ip,
      deviceInfo: 'openclaw-wechat',
      traceId: traceId?.trim() || undefined,
    });
    setSessionCookies(reply, resolved.sessionToken, resolved.csrfToken);
    reply.status(302).header('location', resolved.redirectUrl);
    return reply.send();
  }
}
