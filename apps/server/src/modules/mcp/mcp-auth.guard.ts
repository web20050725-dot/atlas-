import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { McpKeyService } from './mcp-key.service';
import { McpRateLimiterService } from './mcp-rate-limiter.service';
import { MCP_MAX_BATCH_SIZE } from './mcp-server.service';

const AUTH_FAIL_LIMIT_PER_MIN = 20;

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
 * MCP Server 认证守卫：仅接受 Bearer / X-Mcp-Key，认证前执行 IP 级失败防爆破限流，
 * 认证通过后按请求批量条数扣减密钥速率配额并注入绑定用户的 AuthContext。
 */
@Injectable()
export class McpAuthGuard implements CanActivate {
  constructor(
    @Inject(McpKeyService) private readonly keys: McpKeyService,
    @Inject(McpRateLimiterService) private readonly rateLimiter: McpRateLimiterService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<McpAuthenticatedRequest>();
    const response = context
      .switchToHttp()
      .getResponse<{ header?: (name: string, value: string) => void }>();
    const ipScope = `mcp:authfail:${request.ip ?? 'unknown'}`;
    if (this.rateLimiter.peek(ipScope) >= AUTH_FAIL_LIMIT_PER_MIN) {
      response.header?.('Retry-After', '60');
      throw new AppException(
        ERROR_CODES.AUTH_RATE_LIMITED,
        'MCP 认证失败次数过多，请稍后再试',
        429,
        {
          retryAfterSec: 60,
          limitRpm: AUTH_FAIL_LIMIT_PER_MIN,
        },
      );
    }

    const token = extractToken(request);
    if (!token) {
      this.rateLimiter.consume(ipScope, AUTH_FAIL_LIMIT_PER_MIN);
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, '缺少 MCP 访问令牌', 401);
    }

    let authResult: Awaited<ReturnType<McpKeyService['authenticate']>>;
    try {
      authResult = await this.keys.authenticate(token, request.ip ?? null);
    } catch (error) {
      this.rateLimiter.consume(ipScope, AUTH_FAIL_LIMIT_PER_MIN);
      throw error;
    }

    const { auth, key } = authResult;
    const batchCost = Array.isArray(request.body)
      ? Math.max(1, Math.min(request.body.length, MCP_MAX_BATCH_SIZE))
      : 1;
    const rate = this.rateLimiter.consume(
      `mcp:in:${key.id}`,
      key.rateLimitRpm,
      Date.now(),
      batchCost,
    );
    if (!rate.allowed) {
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
