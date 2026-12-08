import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import multipart from '@fastify/multipart';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { env } from './common/config/env';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from './common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from './common/pipes/zod-validation.pipe';
import { resolveTraceId } from './common/trace/trace-id';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ trustProxy: true }),
  );
  await app.register(multipart, {
    limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 10 },
  });

  const fastify = app.getHttpAdapter().getInstance();
  // 在线升级分片走独立 application/octet-stream 通道，单请求上限 8 MB；
  // 常规上传仍由 @fastify/multipart 的 20 MB 限制控制。
  fastify.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: 9 * 1024 * 1024 },
    (_request, body, done) => {
      done(null, body);
    },
  );
  fastify.addHook('onRequest', (request, reply, done) => {
    const raw = request.headers['x-trace-id'];
    const incoming = Array.isArray(raw) ? raw[0] : raw;
    // pino 在 Fastify 之前已为 raw request 分配 id；无外部 traceId 时复用，保证日志与响应头一致。
    const traceId = incoming?.trim() || request.id || resolveTraceId(undefined);
    request.traceId = traceId;
    request.id = traceId;
    reply.header('x-trace-id', traceId);
    done();
  });

  app.useLogger(app.get(Logger));
  app.setGlobalPrefix('api/v1');
  app.enableCors({
    origin:
      env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(',').map((origin) => origin.trim()),
    credentials: true,
  });
  app.useGlobalPipes(new ZodValidationPipe());
  app.useGlobalInterceptors(new EnvelopeInterceptor());
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();

  await app.listen(env.PORT, '0.0.0.0');
}

void bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
