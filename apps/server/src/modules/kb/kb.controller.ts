import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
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
import { KbEvalService } from './kb-eval.service';
import { KbService } from './kb.service';
import {
  kbEvalCaseCreateSchema,
  kbEvalCaseListQuerySchema,
  kbEvalRunCreateSchema,
  kbEvalRunListQuerySchema,
  kbListQuerySchema,
  kbMissedQuerySchema,
  kbRetrievalSettingsSchema,
  kbUploadQuerySchema,
  type KbEvalCaseCreateDto,
  type KbEvalCaseListQueryDto,
  type KbEvalRunCreateDto,
  type KbEvalRunListQueryDto,
  type KbListQueryDto,
  type KbMissedQueryDto,
  type KbRetrievalSettingsDto,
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
  constructor(
    @Inject(KbService) private readonly kb: KbService,
    @Inject(KbEvalService) private readonly evalService: KbEvalService,
  ) {}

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

  // ---------- WP-30：检索增强配置与 RAG 评测闭环 ----------

  @Get('retrieval-settings')
  async retrievalSettings(@CurrentAuth() auth: AuthContext) {
    return this.kb.getRetrievalSettings(auth.tenant.id);
  }

  @Put('retrieval-settings')
  async updateRetrievalSettings(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(kbRetrievalSettingsSchema)) body: KbRetrievalSettingsDto,
  ) {
    return this.kb.updateRetrievalSettings(auth, body);
  }

  @Get('eval/cases')
  async evalCases(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(kbEvalCaseListQuerySchema)) query: KbEvalCaseListQueryDto,
  ) {
    return this.evalService.listCases(auth, query.page, query.pageSize);
  }

  @Post('eval/cases')
  @HttpCode(201)
  async createEvalCase(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(kbEvalCaseCreateSchema)) body: KbEvalCaseCreateDto,
  ) {
    return this.evalService.createCase(auth, body);
  }

  @Delete('eval/cases/:id')
  @HttpCode(200)
  async deleteEvalCase(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.evalService.deleteCase(auth, id);
  }

  @Get('eval/runs')
  async evalRuns(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(kbEvalRunListQuerySchema)) query: KbEvalRunListQueryDto,
  ) {
    return this.evalService.listRuns(auth, query.page, query.pageSize);
  }

  @Post('eval/runs')
  @HttpCode(201)
  async runEval(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(kbEvalRunCreateSchema)) body: KbEvalRunCreateDto,
  ) {
    return this.evalService.run(auth, body);
  }

  @Get('eval/runs/:id')
  async evalRunDetail(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.evalService.getRun(auth, id);
  }
}
