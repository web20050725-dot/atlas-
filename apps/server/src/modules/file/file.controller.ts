import { Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import type { AuthContext } from '../auth/auth.types';
import { DOCUMENT_MAX_BYTES } from './file.security';
import { FileService, contentDisposition } from './file.service';

function isMultipartLimitError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return (
    code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT'
  );
}

@Controller('files')
export class FileController {
  constructor(@Inject(FileService) private readonly fileService: FileService) {}

  @Post('upload')
  @HttpCode(201)
  async upload(@CurrentAuth() auth: AuthContext, @Req() request: FastifyRequest) {
    let part: MultipartFile | undefined;
    try {
      part = await request.file({
        limits: { fileSize: DOCUMENT_MAX_BYTES, files: 1, fields: 10 },
      });
    } catch (error) {
      if (isMultipartLimitError(error)) {
        throw new AppException(
          ERROR_CODES.FILE_TOO_LARGE,
          '文件大小超过限制（普通文件最大 20 MB）',
          413,
        );
      }
      throw error;
    }

    if (!part) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '缺少上传文件字段 file', 400);
    }

    let buffer: Buffer;
    try {
      buffer = await part.toBuffer();
    } catch (error) {
      if (isMultipartLimitError(error)) {
        throw new AppException(
          ERROR_CODES.FILE_TOO_LARGE,
          '文件大小超过限制（普通文件最大 20 MB）',
          413,
        );
      }
      throw error;
    }

    return this.fileService.upload(auth, part.filename, buffer);
  }

  @Get(':id')
  async download(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Res() reply: FastifyReply,
  ) {
    const file = await this.fileService.download(auth, id);
    return reply
      .header('content-type', file.mimeType)
      .header('content-length', String(file.buffer.length))
      .header('content-disposition', contentDisposition(file.filename))
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', 'sandbox')
      .header('cache-control', 'private, max-age=300')
      .send(file.buffer);
  }
}
