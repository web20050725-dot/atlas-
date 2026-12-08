import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { DOCUMENT_MAX_BYTES } from '../file/file.security';
import { KbService } from './kb.service';
import {
  kbListQuerySchema,
  kbMissedQuerySchema,
  kbUploadQuerySchema,
  type KbListQueryDto,
  type KbMissedQueryDto,
  type KbUploadQueryDto,
} from './kb.schemas';

function isMultipartLimitError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return (
    code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT'
  );
}

@Controller('kb')
export class KbController {
  constructor(@Inject(KbService) private readonly kb: KbService) {}

  @Get('documents')
  async documents(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(kbListQuerySchema)) query: KbListQueryDto,
  ) {
    return this.kb.listDocuments(auth, query);
  }

  @Post('documents')
  @HttpCode(201)
  async upload(
    @CurrentAuth() auth: AuthContext,
    @Req() request: FastifyRequest,
    @Query(new ZodValidationPipe(kbUploadQuerySchema)) query: KbUploadQueryDto,
  ) {
    let part: MultipartFile | undefined;
    try {
      part = await request.file({
        limits: { fileSize: DOCUMENT_MAX_BYTES, files: 1, fields: 10 },
      });
    } catch (error) {
      if (isMultipartLimitError(error)) {
        throw new AppException(
          ERROR_CODES.FILE_TOO_LARGE,
          '知识库文件大小超过限制（最大 20 MB）',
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
          '知识库文件大小超过限制（最大 20 MB）',
          413,
        );
      }
      throw error;
    }

    const uploaded = await this.kb.uploadAndCreate(auth, part.filename, buffer, query);
    return uploaded;
  }

  @Delete('documents/:id')
  @HttpCode(200)
  async archive(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.kb.archiveDocument(auth, id);
  }

  @Get('missed-queries')
  async missed(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(kbMissedQuerySchema)) query: KbMissedQueryDto,
  ) {
    return this.kb.listMissed(auth, query);
  }

  @Patch('missed-queries/:id')
  async resolveMissed(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.kb.resolveMissed(auth, id);
  }
}
