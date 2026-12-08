import { Logger } from '@nestjs/common';
import { Client } from 'minio';
import { env } from '../../common/config/env';

export const FILE_STORAGE = Symbol('FILE_STORAGE');

export interface StoredObject {
  key: string;
  size: number;
  contentType: string;
}

export interface FileStorage {
  put(bucket: string, objectKey: string, body: Buffer, contentType: string): Promise<void>;
  get(bucket: string, objectKey: string): Promise<Buffer>;
  list(bucket: string): Promise<StoredObject[]>;
}

function objectId(bucket: string, objectKey: string): string {
  return `${bucket}/${objectKey}`;
}

/** 生产环境使用 MinIO；桶不存在时首次写入自动创建。 */
export class MinioFileStorage implements FileStorage {
  private readonly logger = new Logger(MinioFileStorage.name);
  private readonly client: Client;
  private readonly ensuredBuckets = new Map<string, Promise<void>>();

  constructor(options: {
    endPoint: string;
    port: number;
    useSSL: boolean;
    accessKey: string;
    secretKey: string;
    region: string;
  }) {
    this.client = new Client({
      endPoint: options.endPoint,
      port: options.port,
      useSSL: options.useSSL,
      accessKey: options.accessKey,
      secretKey: options.secretKey,
      region: options.region,
    });
  }

  private async ensureBucket(bucket: string): Promise<void> {
    const existing = this.ensuredBuckets.get(bucket);
    if (existing) return existing;
    const task = (async () => {
      const exists = await this.client.bucketExists(bucket);
      if (!exists) {
        await this.client.makeBucket(bucket);
        this.logger.log({ bucket }, '已创建 MinIO 业务桶');
      }
    })();
    this.ensuredBuckets.set(bucket, task);
    try {
      await task;
    } catch (error) {
      this.ensuredBuckets.delete(bucket);
      throw error;
    }
  }

  async put(bucket: string, objectKey: string, body: Buffer, contentType: string): Promise<void> {
    await this.ensureBucket(bucket);
    await this.client.putObject(bucket, objectKey, body, body.length, {
      'Content-Type': contentType,
    });
  }

  async get(bucket: string, objectKey: string): Promise<Buffer> {
    const stream = await this.client.getObject(bucket, objectKey);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
  }

  async list(bucket: string): Promise<StoredObject[]> {
    const stream = this.client.listObjectsV2(bucket, '', true);
    const objects: StoredObject[] = [];
    for await (const item of stream) {
      if (!item.name) continue;
      objects.push({
        key: item.name,
        size: item.size,
        contentType: item.metaData?.['content-type'] ?? 'application/octet-stream',
      });
    }
    return objects;
  }
}

/** 本地开发与测试在未配置 S3 时使用；重启后对象丢失，不代表生产可用。 */
export class InMemoryFileStorage implements FileStorage {
  private readonly objects = new Map<string, Buffer>();

  async put(bucket: string, objectKey: string, body: Buffer): Promise<void> {
    this.objects.set(objectId(bucket, objectKey), Buffer.from(body));
  }

  async get(bucket: string, objectKey: string): Promise<Buffer> {
    const value = this.objects.get(objectId(bucket, objectKey));
    if (!value) {
      throw new Error(`对象不存在：${objectId(bucket, objectKey)}`);
    }
    return Buffer.from(value);
  }

  async list(bucket: string): Promise<StoredObject[]> {
    const prefix = `${bucket}/`;
    return [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({
        key: key.slice(prefix.length),
        size: value.length,
        contentType: 'application/octet-stream',
      }));
  }
}

export function createFileStorage(): FileStorage {
  const endpoint = env.S3_ENDPOINT;
  const accessKey = env.S3_ACCESS_KEY;
  const secretKey = env.S3_SECRET_KEY;

  if (endpoint && accessKey && secretKey) {
    const url = new URL(endpoint);
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    return new MinioFileStorage({
      endPoint: url.hostname,
      port,
      useSSL: url.protocol === 'https:',
      accessKey,
      secretKey,
      region: env.S3_REGION,
    });
  }

  if (env.NODE_ENV === 'production') {
    throw new Error('生产环境必须配置 S3_ENDPOINT、S3_ACCESS_KEY 与 S3_SECRET_KEY');
  }

  return new InMemoryFileStorage();
}
