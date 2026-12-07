import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { AuthContext } from '../auth/auth.types';
import { ApiKeyService } from './api-key.service';

function header(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

@Injectable()
export class OpenApiGuard implements CanActivate {
  constructor(@Inject(ApiKeyService) private readonly apiKeys: ApiKeyService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const keyId = header(request.headers['x-api-key']);
    const signature = header(request.headers['x-signature']);
    const timestamp = header(request.headers['x-timestamp']);
    const nonce = header(request.headers['x-nonce']);
    if (!keyId || !signature || !timestamp || !nonce) {
      throw new AppException(
        ERROR_CODES.AUTH_UNAUTHORIZED,
        '缺少 X-Api-Key / X-Signature / X-Timestamp / X-Nonce',
        401,
      );
    }
    const result = await this.apiKeys.authenticate({
      keyId,
      signature,
      timestamp,
      nonce,
      method: request.method,
      path: request.url.split('?')[0] ?? request.url,
      ip: request.ip,
    });
    const now = new Date();
    const auth: AuthContext = {
      user: result.user,
      tenant: result.tenant,
      session: {
        id: `api-key:${result.apiKeyId}`,
        tenantId: result.tenantId,
        userId: result.currentUser.id,
        tokenHash: '',
        clientType: 'api',
        deviceInfo: null,
        ip: request.ip,
        expiresAt: new Date(now.getTime() + 60_000),
        lastActiveAt: now,
        revokedAt: null,
        createdAt: now,
      },
      currentUser: result.currentUser,
      via: 'bearer',
    };
    request.auth = auth;
    request.currentUser = result.currentUser;
    (request as FastifyRequest & { apiKeyId?: string }).apiKeyId = result.apiKeyId;
    return true;
  }
}
