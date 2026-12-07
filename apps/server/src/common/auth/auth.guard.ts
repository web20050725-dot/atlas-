import { timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { AuthService } from '../../modules/auth/auth.service';
import { CSRF_COOKIE, SESSION_COOKIE, setSessionCookie } from '../../modules/auth/auth.cookies';
import { readCookie } from '../http/cookies';
import { IS_PUBLIC_KEY } from './public.decorator';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MUST_CHANGE_PASSWORD_ALLOWED = new Set([
  '/api/v1/me',
  '/api/v1/auth/logout',
  '/api/v1/auth/change-password',
]);

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function tokensEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const auth = await this.authService.authenticate(request);
    if (!auth) {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, '请先登录', 401);
    }

    if (auth.via === 'cookie' && !SAFE_METHODS.has(request.method.toUpperCase())) {
      const csrfHeader = headerValue(request.headers['x-csrf-token']);
      const csrfCookie = readCookie(request, CSRF_COOKIE);
      if (!csrfHeader || !csrfCookie || !tokensEqual(csrfHeader, csrfCookie)) {
        throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, 'CSRF 校验失败，请刷新后重试', 403);
      }
    }

    request.auth = auth;
    request.currentUser = auth.currentUser;

    if (auth.user.mustChangePassword) {
      const path = request.url.split('?')[0] ?? request.url;
      if (!MUST_CHANGE_PASSWORD_ALLOWED.has(path)) {
        throw new AppException(
          ERROR_CODES.AUTH_PASSWORD_MUST_CHANGE,
          '首次登录必须修改初始密码',
          403,
          { reason: 'must_change_password' },
        );
      }
    }

    if (auth.via === 'cookie') {
      const renewed = await this.authService.renewSessionIfNeeded(auth);
      const sessionToken = readCookie(request, SESSION_COOKIE);
      if (renewed && sessionToken) {
        setSessionCookie(reply, sessionToken);
      }
    }

    return true;
  }
}
