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
  Query,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { RecordService } from './record.service';
import {
  recordActionSchema,
  recordCommentSchema,
  recordCreateSchema,
  recordExportSchema,
  recordHistoryQuerySchema,
  recordImportCommitSchema,
  recordImportPreviewSchema,
  recordPrintSchema,
  recordQuerySchema,
  recordUpdateSchema,
  type RecordActionInput,
  type RecordCommentInput,
  type RecordCreateInput,
  type RecordExportInput,
  type RecordImportCommitInput,
  type RecordImportPreviewInput,
  type RecordPrintInput,
  type RecordQueryInput,
  type RecordUpdateInput,
} from './record.schemas';

@Controller('records')
export class RecordController {
  constructor(@Inject(RecordService) private readonly recordService: RecordService) {}

  @Post(':objectCode/query')
  @HttpCode(200)
  async query(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Body(new ZodValidationPipe(recordQuerySchema)) body: RecordQueryInput,
  ) {
    return this.recordService.query(auth, objectCode, body);
  }

  @Post(':objectCode')
  @HttpCode(201)
  async create(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Body(new ZodValidationPipe(recordCreateSchema)) body: RecordCreateInput,
  ) {
    return this.recordService.create(auth, objectCode, body);
  }

  @Get('exports/:taskId')
  async downloadExport(
    @CurrentAuth() auth: AuthContext,
    @Param('taskId') taskId: string,
    @Res() reply: FastifyReply,
  ) {
    const file = await this.recordService.downloadExport(auth, taskId);
    return reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="${encodeURIComponent(file.filename)}"`)
      .header('cache-control', 'private, no-store')
      .send(file.buffer);
  }

  @Get(':objectCode/:id')
  async detail(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Param('id') id: string,
  ) {
    return this.recordService.getDetail(auth, objectCode, id);
  }

  @Patch(':objectCode/:id')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(recordUpdateSchema)) body: RecordUpdateInput,
  ) {
    return this.recordService.update(auth, objectCode, id, body);
  }

  @Delete(':objectCode/:id')
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Param('id') id: string,
  ) {
    return this.recordService.remove(auth, objectCode, id);
  }

  @Post(':objectCode/:id/action')
  @HttpCode(200)
  async action(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(recordActionSchema)) body: RecordActionInput,
  ) {
    return this.recordService.action(auth, objectCode, id, body);
  }

  @Post(':objectCode/:id/comments')
  @HttpCode(201)
  async addComment(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(recordCommentSchema)) body: RecordCommentInput,
  ) {
    return this.recordService.addComment(auth, objectCode, id, body);
  }

  @Get(':objectCode/:id/comments')
  async listComments(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Param('id') id: string,
    @Query(new ZodValidationPipe(recordHistoryQuerySchema))
    query: { page: number; pageSize: number },
  ) {
    return this.recordService.listComments(auth, objectCode, id, query.page, query.pageSize);
  }

  @Get(':objectCode/:id/histories')
  async listHistories(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Param('id') id: string,
    @Query(new ZodValidationPipe(recordHistoryQuerySchema))
    query: { page: number; pageSize: number },
  ) {
    return this.recordService.listHistories(auth, objectCode, id, query.page, query.pageSize);
  }

  @Post(':objectCode/:id/print')
  @HttpCode(200)
  async print(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(recordPrintSchema)) body: RecordPrintInput,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.recordService.print(auth, objectCode, id, body);
    if (result.format === 'pdf' && 'buffer' in result && 'filename' in result) {
      reply
        .header('content-type', 'application/pdf')
        .header(
          'content-disposition',
          `attachment; filename="${encodeURIComponent(result.filename ?? `${id}.pdf`)}"`,
        );
      return result.buffer;
    }
    return result;
  }

  @Post(':objectCode/export')
  @HttpCode(200)
  async exportExcel(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Body(new ZodValidationPipe(recordExportSchema)) body: RecordExportInput,
  ) {
    return this.recordService.exportExcel(auth, objectCode, body);
  }

  @Post(':objectCode/import/preview')
  @HttpCode(200)
  async previewImport(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Body(new ZodValidationPipe(recordImportPreviewSchema)) body: RecordImportPreviewInput,
  ) {
    return this.recordService.previewImport(auth, objectCode, body);
  }

  @Post(':objectCode/import/commit')
  @HttpCode(200)
  async commitImport(
    @CurrentAuth() auth: AuthContext,
    @Param('objectCode') objectCode: string,
    @Body(new ZodValidationPipe(recordImportCommitSchema)) body: RecordImportCommitInput,
  ) {
    return this.recordService.commitImport(auth, objectCode, body);
  }
}
