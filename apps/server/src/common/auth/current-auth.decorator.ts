import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { AuthContext } from '../../modules/auth/auth.types';

/** 读取全局认证守卫注入的当前会话；仅用于已登录接口。 */
export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthContext => {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (!request.auth) {
      throw new Error('CurrentAuth 只能用于受保护接口');
    }
    return request.auth;
  },
);
