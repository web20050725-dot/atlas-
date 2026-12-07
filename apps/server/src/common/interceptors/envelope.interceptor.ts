import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { map, type Observable } from 'rxjs';
import type { ApiSuccess } from '@atlas/shared-types';

function isApiSuccess(value: unknown): value is ApiSuccess<unknown> {
  return typeof value === 'object' && value !== null && 'data' in value && 'meta' in value;
}

@Injectable()
export class EnvelopeInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();

    return next.handle().pipe(
      map((data: unknown) => {
        if (isApiSuccess(data)) {
          return data;
        }

        return {
          data: data ?? null,
          meta: {
            traceId: request.traceId || request.id,
            timestamp: new Date().toISOString(),
          },
        } satisfies ApiSuccess<unknown>;
      }),
    );
  }
}
