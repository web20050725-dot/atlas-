import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import multipart from '@fastify/multipart';
import sharp from 'sharp';
import { eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { users } from '../src/common/db/schema/auth';
import { files } from '../src/common/db/schema/report';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nK0AAAAASUVORK5CYII=',
  'base64',
);

interface InjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  json: <T = unknown>() => T;
  body: string;
  rawPayload?: Buffer;
}

function setCookies(response: InjectResponse): string[] {
  const raw = response.headers['set-cookie'];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function cookieHeader(response: InjectResponse): string {
  return setCookies(response)
    .map((cookie) => cookie.split(';')[0])
    .filter(Boolean)
    .join('; ');
}

function cookieValue(response: InjectResponse, name: string): string | undefined {
  const cookie = setCookies(response).find((item) => item.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1).split(';')[0] ?? '') : undefined;
}

function multipartBody(
  filename: string,
  content: Buffer,
  contentType = 'application/octet-stream',
): { boundary: string; body: Buffer } {
  const boundary = `----atlas-${randomUUID()}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return { boundary, body: Buffer.concat([head, content, tail]) };
}

describeWithDatabase('WP-08 文件上传、鉴权下载与安全校验', () => {
  let database: Database;
  let app: NestFastifyApplication;
  let adminCookie = '';
  let adminCsrf = '';
  let tenantId = '';

  async function inject(
    method: 'GET' | 'POST',
    url: string,
    options: {
      payload?: unknown;
      cookie?: string;
      csrf?: string;
      headers?: Record<string, string>;
    } = {},
  ): Promise<InjectResponse> {
    const headers: Record<string, string> = { ...options.headers };
    if (options.cookie) headers.cookie = options.cookie;
    if (options.csrf) headers['x-csrf-token'] = options.csrf;
    return (await app.inject({
      method,
      url,
      headers,
      payload: options.payload as object | Buffer | undefined,
    })) as unknown as InjectResponse;
  }

  async function upload(filename: string, content: Buffer, contentType?: string) {
    const { boundary, body } = multipartBody(filename, content, contentType);
    return inject('POST', '/api/v1/files/upload', {
      payload: body,
      cookie: adminCookie,
      csrf: adminCsrf,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    database = createDatabase(databaseUrl).db;
    await database.execute(sql`truncate table tenants cascade`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.register(multipart, {
      limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 10 },
    });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const bootstrap = await inject('POST', '/api/v1/system/bootstrap', {
      payload: {
        companyName: 'WP-08 测试企业',
        adminUsername: 'admin',
        adminName: '系统管理员',
        adminPassword: 'Atlas12345',
      },
    });
    expect(bootstrap.statusCode).toBe(200);

    const login = await inject('POST', '/api/v1/auth/login', {
      payload: { username: 'admin', password: 'Atlas12345' },
    });
    expect(login.statusCode).toBe(200);
    adminCookie = cookieHeader(login);
    adminCsrf = cookieValue(login, 'atlas_csrf') ?? '';

    const rows = await database
      .select({ tenantId: sql<string>`tenant_id` })
      .from(users)
      .where(eq(users.username, 'admin'))
      .limit(1);
    tenantId = rows[0]?.tenantId ?? '';
    expect(tenantId).toBeTruthy();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (database) {
      await database.execute(sql`truncate table tenants cascade`);
      await database.$client.end();
    }
  });

  it('上传图片后写入 files 表，并可通过鉴权接口下载', async () => {
    const uploadResponse = await upload('../../资料/logo.png', PNG_1X1, 'image/png');
    expect(uploadResponse.statusCode).toBe(201);
    const result = uploadResponse.json<{
      data: { fileId: string; url: string; filename: string; size: number; sha256: string };
    }>().data;
    expect(result.fileId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.filename).toBe('logo.png');
    expect(result.size).toBe(PNG_1X1.length);
    expect(result.url).toBe(`/api/v1/files/${result.fileId}`);
    expect(result.sha256).toHaveLength(64);

    const rows = await database.select().from(files).where(eq(files.id, result.fileId)).limit(1);
    expect(rows[0]?.objectKey.startsWith(`${tenantId}/`)).toBe(true);
    expect(rows[0]?.objectKey.endsWith('.png')).toBe(true);
    expect(rows[0]?.bucket).toBeTruthy();

    const download = await inject('GET', `/api/v1/files/${result.fileId}`, {
      cookie: adminCookie,
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toBe('image/png');
    expect(download.headers['x-content-type-options']).toBe('nosniff');
    expect(String(download.headers['content-disposition'])).toContain('filename="logo.png"');
    expect(download.rawPayload ?? Buffer.from(download.body, 'binary')).toEqual(PNG_1X1);

    const anonymous = await inject('GET', `/api/v1/files/${result.fileId}`);
    expect(anonymous.statusCode).toBe(401);
  });

  it('上传大图时自动压缩并保持可读', async () => {
    const width = 2000;
    const height = 1500;
    const raw = randomBytes(width * height * 3);
    const original = await sharp(raw, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 100 })
      .toBuffer();
    expect(original.length).toBeGreaterThan(200 * 1024);

    const uploadResponse = await upload('large.jpg', original, 'image/jpeg');
    expect(uploadResponse.statusCode).toBe(201);
    const result = uploadResponse.json<{ data: { fileId: string; size: number } }>().data;
    expect(result.size).toBeLessThan(original.length);

    const download = await inject('GET', `/api/v1/files/${result.fileId}`, {
      cookie: adminCookie,
    });
    expect(download.statusCode).toBe(200);
    const stored = download.rawPayload ?? Buffer.from(download.body, 'binary');
    expect(stored.length).toBe(result.size);
    const metadata = await sharp(stored).metadata();
    expect(metadata.width).toBeLessThanOrEqual(2560);
    expect(metadata.height).toBeLessThanOrEqual(2560);
  });

  it('拒绝可执行后缀与伪装扩展名', async () => {
    const exe = await upload('payload.exe', Buffer.from('MZ fake executable'));
    expect(exe.statusCode).toBe(400);
    expect(exe.json<{ error: { code: string } }>().error.code).toBe('FILE_TYPE_NOT_ALLOWED');

    const fakePng = await upload('fake.png', Buffer.from('%PDF-1.7\nnot an image'));
    expect(fakePng.statusCode).toBe(400);
    expect(fakePng.json<{ error: { code: string } }>().error.code).toBe('FILE_TYPE_NOT_ALLOWED');

    const html = await upload('page.html', Buffer.from('<html><script>alert(1)</script></html>'));
    expect(html.statusCode).toBe(400);
  });
});
