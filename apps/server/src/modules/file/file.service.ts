import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import sharp, { type Metadata } from 'sharp';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { env } from '../../common/config/env';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { FileRepository } from './file.repository';
import { inspectUpload, type FileKind } from './file.security';
import { FILE_STORAGE, type FileStorage } from './file.storage';

const IMAGE_MIN_COMPRESS_BYTES = 200 * 1024;
const IMAGE_MAX_EDGE = 2560;
const IMAGE_MAX_PIXELS = 40_000_000;

export interface UploadedFileResult {
  fileId: string;
  url: string;
  filename: string;
  size: number;
  mimeType: string;
  sha256: string;
}

export interface DownloadedFile {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  size: number;
}

interface CompressibleImage {
  buffer: Buffer;
  kind: FileKind;
  extension: string;
}

@Injectable()
export class FileService {
  private readonly logger = new Logger(FileService.name);

  constructor(
    @Inject(FileRepository) private readonly repository: FileRepository,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** 上传入口：先校验真实类型与大小，再按需压缩图片，最后落 MinIO 与 files 表。 */
  async upload(auth: AuthContext, rawFilename: string, raw: Buffer): Promise<UploadedFileResult> {
    const inspected = inspectUpload(rawFilename, raw);
    const buffer = await this.maybeCompressImage({
      buffer: raw,
      kind: inspected.kind,
      extension: inspected.extension,
    });
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const objectKey = this.buildObjectKey(auth.tenant.id, inspected.extension);
    const bucket = env.S3_BUCKET;

    await this.storage.put(bucket, objectKey, buffer, inspected.mimeType);
    const record = await this.repository.create({
      tenantId: auth.tenant.id,
      bucket,
      objectKey,
      filename: inspected.filename,
      mimeType: inspected.mimeType,
      sizeBytes: buffer.length,
      sha256,
      uploadedBy: auth.user.id,
    });

    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'file.upload',
      targetType: 'file',
      targetId: record.id,
      detail: {
        filename: inspected.filename,
        mimeType: inspected.mimeType,
        sizeBytes: buffer.length,
        compressed: buffer.length !== raw.length,
      },
      result: 'ok',
      ip: auth.session.ip,
    });

    return {
      fileId: record.id,
      url: `/api/v1/files/${record.id}`,
      filename: record.filename,
      size: record.sizeBytes,
      mimeType: record.mimeType,
      sha256: record.sha256,
    };
  }

  /** WP-30：知识库 OCR 等内部任务将解析出的图片落盘为租户文件，返回可访问 URL。 */
  async storeForTenant(input: {
    tenantId: string;
    userId: string;
    filename: string;
    buffer: Buffer;
    mimeType: string;
  }): Promise<{ fileId: string; url: string }> {
    const extension =
      extname(input.filename).toLowerCase() ||
      {
        'image/png': '.png',
        'image/jpeg': '.jpg',
        'image/webp': '.webp',
        'image/gif': '.gif',
      }[input.mimeType.toLowerCase()] ||
      '.bin';
    const sha256 = createHash('sha256').update(input.buffer).digest('hex');
    const objectKey = this.buildObjectKey(input.tenantId, extension);
    const bucket = env.S3_BUCKET;
    const filename = input.filename.replace(/[\\/]/g, '_').slice(0, 200) || `image${extension}`;
    await this.storage.put(bucket, objectKey, input.buffer, input.mimeType);
    const record = await this.repository.create({
      tenantId: input.tenantId,
      bucket,
      objectKey,
      filename,
      mimeType: input.mimeType,
      sizeBytes: input.buffer.length,
      sha256,
      uploadedBy: input.userId,
    });
    return { fileId: record.id, url: `/api/v1/files/${record.id}` };
  }

  /** 下载入口：租户隔离后从对象存储读取；业务记录级权限由 WP-09 记录服务继续校验。 */
  async download(auth: AuthContext, fileId: string): Promise<DownloadedFile> {
    return this.downloadForTenant(auth.tenant.id, fileId);
  }

  /** 内部任务（知识库解析等）已持有可信 tenantId 时使用，不绕过租户隔离。 */
  async downloadForTenant(tenantId: string, fileId: string): Promise<DownloadedFile> {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(fileId)
    ) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '文件不存在', 404);
    }
    const record = await this.repository.findById(tenantId, fileId);
    if (!record) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '文件不存在', 404);
    }

    try {
      const buffer = await this.storage.get(record.bucket, record.objectKey);
      return {
        buffer,
        filename: record.filename,
        mimeType: record.mimeType,
        size: record.sizeBytes,
      };
    } catch (error) {
      this.logger.error(
        {
          fileId,
          bucket: record.bucket,
          objectKey: record.objectKey,
          error: error instanceof Error ? error.message : String(error),
        },
        '读取文件对象失败',
      );
      throw new AppException(ERROR_CODES.NOT_FOUND, '文件内容不存在或已损坏', 404);
    }
  }

  private buildObjectKey(tenantId: string, extension: string): string {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    return `${tenantId}/${year}/${month}/${randomUUID()}${extension}`;
  }

  private async maybeCompressImage(input: CompressibleImage): Promise<Buffer> {
    if (input.kind !== 'image' || input.extension === '.gif') {
      return input.buffer;
    }

    let metadata: Metadata;
    try {
      metadata = await sharp(input.buffer, { limitInputPixels: IMAGE_MAX_PIXELS }).metadata();
    } catch {
      throw new AppException(ERROR_CODES.FILE_TYPE_NOT_ALLOWED, '图片文件无法解析', 400);
    }

    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    if (width * height > IMAGE_MAX_PIXELS) {
      throw new AppException(ERROR_CODES.FILE_TYPE_NOT_ALLOWED, '图片像素超过安全上限', 400);
    }

    if (
      input.buffer.length <= IMAGE_MIN_COMPRESS_BYTES &&
      width <= IMAGE_MAX_EDGE &&
      height <= IMAGE_MAX_EDGE
    ) {
      return input.buffer;
    }

    try {
      let pipeline = sharp(input.buffer, {
        failOn: 'none',
        limitInputPixels: IMAGE_MAX_PIXELS,
      })
        .rotate()
        .resize({
          width: IMAGE_MAX_EDGE,
          height: IMAGE_MAX_EDGE,
          fit: 'inside',
          withoutEnlargement: true,
        });

      if (input.extension === '.jpg' || input.extension === '.jpeg') {
        pipeline = pipeline.jpeg({ quality: 82, mozjpeg: true });
      } else if (input.extension === '.png') {
        pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
      } else if (input.extension === '.webp') {
        pipeline = pipeline.webp({ quality: 82 });
      } else {
        return input.buffer;
      }

      const output = await pipeline.toBuffer();
      return output.length < input.buffer.length ? output : input.buffer;
    } catch {
      throw new AppException(ERROR_CODES.FILE_TYPE_NOT_ALLOWED, '图片压缩失败', 400);
    }
  }
}

export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
