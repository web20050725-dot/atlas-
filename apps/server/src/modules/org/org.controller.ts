import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import {
  createInviteSchema,
  createUserSchema,
  importCommitSchema,
  importPreviewSchema,
  offboardSchema,
  replaceEmploymentsSchema,
  resetPasswordSchema,
  treeQuerySchema,
  updateUserSchema,
  userListQuerySchema,
  type CreateInviteInput,
  type CreateUserInput,
  type ImportRowInput,
  type OffboardInput,
  type ReplaceEmploymentsInput,
  type UpdateUserInput,
  type UserListQueryInput,
} from './org.schemas';
import { OrgService } from './org.service';

@Controller('org')
export class OrgController {
  constructor(@Inject(OrgService) private readonly orgService: OrgService) {}

  @Get('types')
  async types(@CurrentAuth() auth: AuthContext) {
    return this.orgService.listTypes(auth);
  }

  @Get('tree')
  async tree(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(treeQuerySchema)) query: { includeArchived: boolean },
  ) {
    return this.orgService.getTree(auth, query.includeArchived);
  }

  @Get('positions')
  async positions(@CurrentAuth() auth: AuthContext) {
    return this.orgService.listPositions(auth);
  }

  @Get('grades')
  async grades(@CurrentAuth() auth: AuthContext) {
    return this.orgService.listGrades(auth);
  }

  @Get('users/import-template')
  async importTemplate(@CurrentAuth() auth: AuthContext, @Res() reply: FastifyReply) {
    const buffer = await this.orgService.getImportTemplate(auth);
    return reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', 'attachment; filename="atlas-org-users-template.xlsx"')
      .send(buffer);
  }

  @Get('users')
  async users(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(userListQuerySchema)) query: UserListQueryInput,
  ) {
    const result = await this.orgService.listUsers(auth, query);
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Get('users/:id')
  async user(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.orgService.getUser(auth, id);
  }

  @Post('users')
  @HttpCode(201)
  async createUser(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createUserSchema)) body: CreateUserInput,
  ) {
    return this.orgService.createUser(auth, body);
  }

  @Patch('users/:id')
  async updateUser(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateUserSchema)) body: UpdateUserInput,
  ) {
    return this.orgService.updateUser(auth, id, body);
  }

  @Post('users/:id/reset-password')
  @HttpCode(200)
  async resetPassword(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(resetPasswordSchema)) body: { newPassword?: string },
  ) {
    return this.orgService.resetPassword(auth, id, body.newPassword);
  }

  @Post('users/:id/offboard')
  @HttpCode(200)
  async offboard(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(offboardSchema)) body: OffboardInput,
  ) {
    return this.orgService.offboard(auth, id, body);
  }

  @Put('users/:id/employments')
  async replaceEmployments(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(replaceEmploymentsSchema)) body: ReplaceEmploymentsInput,
  ) {
    return this.orgService.replaceEmployments(auth, id, body);
  }

  @Post('users/import/preview')
  @HttpCode(200)
  async previewImport(
    @CurrentAuth() auth: AuthContext,
    @Req() request: FastifyRequest,
    @Body() rawBody: unknown,
  ) {
    let contentBase64: string;
    if (typeof request.isMultipart === 'function' && request.isMultipart()) {
      const file = await request.file();
      if (!file) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '请上传 Excel 文件', 400);
      }
      const buffer = await file.toBuffer();
      contentBase64 = buffer.toString('base64');
    } else {
      const parsed = importPreviewSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new AppException(
          ERROR_CODES.VALIDATION_FAILED,
          '请求参数校验失败',
          400,
          parsed.error.flatten(),
        );
      }
      contentBase64 = parsed.data.contentBase64;
    }
    return this.orgService.previewImport(auth, contentBase64);
  }

  @Post('users/import/commit')
  @HttpCode(200)
  async commitImport(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(importCommitSchema))
    body: { rows: ImportRowInput[]; defaultPassword?: string },
  ) {
    return this.orgService.commitImport(auth, body.rows, body.defaultPassword);
  }

  @Post('invites')
  @HttpCode(201)
  async createInvite(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createInviteSchema)) body: CreateInviteInput,
  ) {
    return this.orgService.createInvite(auth, body);
  }
}
