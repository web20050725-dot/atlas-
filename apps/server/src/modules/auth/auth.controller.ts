import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { CurrentUser } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { setSessionCookies, clearSessionCookies } from './auth.cookies';
import {
  changePasswordSchema,
  inviteAcceptSchema,
  loginSchema,
  type ChangePasswordInput,
  type InviteAcceptInput,
  type ServerLoginInput,
} from './auth.schemas';
import { AuthService } from './auth.service';
import type { AuthContext, AuthClientType, LoginOutcome } from './auth.types';

function requestMeta(request: FastifyRequest, clientType: AuthClientType) {
  const userAgent = request.headers['user-agent'];
  return {
    ip: request.ip,
    deviceInfo: typeof userAgent === 'string' ? userAgent.slice(0, 500) : undefined,
    traceId: request.traceId,
    clientType,
  };
}

function toResponse(outcome: LoginOutcome): {
  user: CurrentUser;
  token?: string;
  csrfToken?: string;
} {
  if (outcome.cookie) {
    return { user: outcome.user, csrfToken: outcome.csrfToken };
  }
  return { user: outcome.user, token: outcome.sessionToken };
}

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(loginSchema)) body: ServerLoginInput,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const outcome = await this.authService.login(
      {
        username: body.username,
        password: body.password,
        clientType: body.clientType,
      },
      requestMeta(request, body.clientType),
    );
    if (outcome.cookie && outcome.csrfToken) {
      setSessionCookies(reply, outcome.sessionToken, outcome.csrfToken);
    }
    return toResponse(outcome);
  }

  @Public()
  @Get('invite/:token')
  async getInvite(@Param('token') token: string) {
    return this.authService.getInvite(token);
  }

  @Public()
  @Post('invite/:token/accept')
  @HttpCode(200)
  async acceptInvite(
    @Param('token') token: string,
    @Body(new ZodValidationPipe(inviteAcceptSchema)) body: InviteAcceptInput,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const outcome = await this.authService.acceptInvite(token, body, requestMeta(request, 'web'));
    if (outcome.cookie && outcome.csrfToken) {
      setSessionCookies(reply, outcome.sessionToken, outcome.csrfToken);
    }
    return toResponse(outcome);
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@CurrentAuth() auth: AuthContext, @Res({ passthrough: true }) reply: FastifyReply) {
    await this.authService.logout(auth);
    clearSessionCookies(reply);
    return { loggedOut: true };
  }

  @Post('change-password')
  @HttpCode(200)
  async changePassword(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(changePasswordSchema)) body: ChangePasswordInput,
  ): Promise<CurrentUser> {
    return this.authService.changePassword(auth, body);
  }
}
