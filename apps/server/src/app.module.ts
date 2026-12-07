import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { env } from './common/config/env';
import { HealthModule } from './modules/health/health.module';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: env.LOG_LEVEL,
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'res.headers["set-cookie"]',
            'password',
            'passwordHash',
            'token',
            'accessToken',
            'refreshToken',
            'secret',
            'apiKey',
            'authorization',
            'cookie',
            'idCard',
            'bankAccount',
            'phone',
          ],
          censor: '[REDACTED]',
        },
        customProps: (request) => {
          const req = request as unknown as {
            id?: string;
            traceId?: string;
            headers?: Record<string, string | string[] | undefined>;
          };
          const raw = req.headers?.['x-trace-id'];
          const incoming = Array.isArray(raw) ? raw[0] : raw;
          return { traceId: incoming?.trim() || req.traceId || req.id };
        },
        transport:
          env.NODE_ENV === 'development'
            ? {
                target: 'pino-pretty',
                options: {
                  singleLine: true,
                  translateTime: 'SYS:standard',
                },
              }
            : undefined,
      },
    }),
    HealthModule,
  ],
})
export class AppModule {}
