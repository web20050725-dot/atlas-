import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { McpKeyService } from './mcp-key.service';
import { McpRateLimiterService } from './mcp-rate-limiter.service';

export interface McpRequestContext {
  auth: Awaited<ReturnType<McpKeyService['authenticate']>>['auth'];
  key: Awaited<ReturnType<McpKeyService['authenticate']>>['key'];
  rateLimit: { count: number; remaining: number };
}

export type McpAuthenticatedRequest = FastifyRequest & { mcpContext?: McpRequestContext };

function extractToken(request: FastifyRequest): string | null {
  const authorization = request.headers.authorization;
  if (typeof authorization === 'string' && authorization.toLowerCase().startsWith('bearer ')) {
    const token = authorization.slice(7).trim();
    if (token) return token;
  }
  const headerKey = request.headers['x-mcp-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) return headerKey.trim();
  return null;
}

/**
 * MCP Server 认证守卫：仅接受 Bearer / X-Mcp-Key，认证通过后把绑定用户的 AuthContext
 * 写入请求上下文，后续工具全部按该用户的功能权限与数据范围执行。
 */
@Injectable()
export class McpAuthGuard implements CanActivate {
  constructor(
    @Inject(McpKeyService) private readonly keys: McpKeyService,
    @Inject(McpRateLimiterService) private readonly rateLimiter: McpRateLimiterService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<McpAuthenticatedRequest>();
    const token = extractToken(request);
    if (!token) {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, '缺少 MCP 访问令牌', 401);
    }
    const { auth, key } = await this.keys.authenticate(token, request.ip ?? null);
    const rate = this.rateLimiter.consume(`mcp:in:${key.id}`, key.rateLimitRpm);
    if (!rate.allowed) {
      const response = context
        .switchToHttp()
        .getResponse<{ header?: (name: string, value: string) => void }>();
      response.header?.('Retry-After', String(rate.retryAfterSec));
      throw new AppException(ERROR_CODES.AUTH_RATE_LIMITED, 'MCP 调用超过速率限制', 429, {
        retryAfterSec: rate.retryAfterSec,
        limitRpm: key.rateLimitRpm,
      });
    }
    request.mcpContext = {
      auth,
      key,
      rateLimit: { count: rate.count, remaining: rate.remaining },
    };
    return true;
  }
}
