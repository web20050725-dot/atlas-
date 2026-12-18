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
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { contentDisposition } from '../file/file.service';
import { CollabAnnouncementsService } from './collab-announcements.service';
import { CollabDocLibraryService } from './collab-doc-library.service';
import { CollabProjectsService } from './collab-projects.service';
import { CollabReportsService } from './collab-reports.service';
import { CollabSchedulesService } from './collab-schedules.service';
import {
  announcementListQuerySchema,
  completeScheduleSchema,
  createAnnouncementSchema,
  createDocDocumentSchema,
  createDocFolderSchema,
  createDocShareSchema,
  createDocSpaceSchema,
  createDocVersionSchema,
  createLeaveDaysSchema,
  createProjectSchema,
  createProjectVersionSchema,
  createReportSchema,
  createScheduleSchema,
  createTaskSchema,
  docListQuerySchema,
  missingReportQuerySchema,
  reportCommentSchema,
  reportListQuerySchema,
  reviewReportSchema,
  scheduleListQuerySchema,
  setDocFolderPermissionsSchema,
  taskCommentSchema,
  timelineQuerySchema,
  updateProjectSchema,
  updateTaskSchema,
  type AnnouncementListQueryInput,
  type CompleteScheduleInput,
  type CreateAnnouncementInput,
  type CreateDocDocumentInput,
  type CreateDocFolderInput,
  type CreateDocShareInput,
  type CreateDocSpaceInput,
  type CreateDocVersionInput,
  type CreateLeaveDaysInput,
  type CreateProjectInput,
  type CreateProjectVersionInput,
  type CreateReportInput,
  type CreateScheduleInput,
  type CreateTaskInput,
  type DocListQueryInput,
  type MissingReportQueryInput,
  type ReportCommentInput,
  type ReportListQueryInput,
  type ReviewReportInput,
  type ScheduleListQueryInput,
  type SetDocFolderPermissionsInput,
  type TaskCommentInput,
  type TimelineQueryInput,
  type UpdateProjectInput,
  type UpdateTaskInput,
} from './collab.schemas';

function parseOptionalVersion(raw?: string): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, '文档版本号不合法', 400);
  }
  return parsed;
}

@Controller('collab')
export class CollabController {
  constructor(
    @Inject(CollabAnnouncementsService)
    private readonly announcements: CollabAnnouncementsService,
    @Inject(CollabReportsService) private readonly reports: CollabReportsService,
    @Inject(CollabSchedulesService) private readonly schedules: CollabSchedulesService,
    @Inject(CollabProjectsService) private readonly projects: CollabProjectsService,
    @Inject(CollabDocLibraryService) private readonly docs: CollabDocLibraryService,
  ) {}

  /* ------------------------------ 公告 ------------------------------ */

  @Post('announcements')
  createAnnouncement(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createAnnouncementSchema)) body: CreateAnnouncementInput,
  ) {
    return this.announcements.create(auth, body);
  }

  @Get('announcements')
  listAnnouncements(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(announcementListQuerySchema))
    query: AnnouncementListQueryInput,
  ) {
    return this.announcements.list(auth, query);
  }

  @Get('announcements/:id')
  announcementDetail(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.announcements.detail(auth, id);
  }

  @Post('announcements/:id/read')
  @HttpCode(200)
  readAnnouncement(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.announcements.markRead(auth, id);
  }

  @Get('announcements/:id/reads')
  announcementReceipts(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.announcements.receipts(auth, id);
  }

  @Get('announcements/:id/unread/export')
  async exportAnnouncementUnread(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Res() reply: FastifyReply,
  ) {
    const result = await this.announcements.exportUnread(auth, id);
    return reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-length', String(result.buffer.length))
      .header('content-disposition', contentDisposition(result.filename))
      .header('x-content-type-options', 'nosniff')
      .send(result.buffer);
  }

  @Post('announcements/:id/remind')
  @HttpCode(200)
  remindAnnouncement(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.announcements.remindUnread(auth, id);
  }

  /* ------------------------------ 汇报 ------------------------------ */

  @Get('report-templates')
  reportTemplates() {
    return this.reports.templates();
  }

  @Post('reports')
  createReport(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createReportSchema)) body: CreateReportInput,
  ) {
    return this.reports.create(auth, body);
  }

  @Get('reports')
  listReports(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(reportListQuerySchema)) query: ReportListQueryInput,
  ) {
    return this.reports.list(auth, query);
  }

  @Get('reports/missing')
  missingReports(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(missingReportQuerySchema)) query: MissingReportQueryInput,
  ) {
    return this.reports.missing(auth, query);
  }

  @Post('reports/leave-days')
  @HttpCode(200)
  addLeaveDays(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createLeaveDaysSchema)) body: CreateLeaveDaysInput,
  ) {
    return this.reports.addLeaveDays(auth, body);
  }

  @Get('reports/:id')
  reportDetail(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.reports.detail(auth, id);
  }

  @Post('reports/:id/review')
  @HttpCode(200)
  reviewReport(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(reviewReportSchema)) body: ReviewReportInput,
  ) {
    return this.reports.review(auth, id, body);
  }

  @Post('reports/:id/comments')
  addReportComment(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(reportCommentSchema)) body: ReportCommentInput,
  ) {
    return this.reports.addComment(auth, id, body);
  }

  /* ------------------------------ 日程 ------------------------------ */

  @Post('schedules')
  createSchedule(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createScheduleSchema)) body: CreateScheduleInput,
  ) {
    return this.schedules.create(auth, body);
  }

  @Get('schedules')
  listSchedules(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(scheduleListQuerySchema)) query: ScheduleListQueryInput,
  ) {
    return this.schedules.list(auth, query);
  }

  @Get('schedules/:id')
  scheduleDetail(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.schedules.detail(auth, id);
  }

  @Post('schedules/:id/complete')
  @HttpCode(200)
  completeSchedule(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(completeScheduleSchema)) body: CompleteScheduleInput,
  ) {
    return this.schedules.complete(auth, id, body);
  }

  /* ------------------------------ 项目与任务 ------------------------------ */

  @Post('projects')
  createProject(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createProjectSchema)) body: CreateProjectInput,
  ) {
    return this.projects.create(auth, body);
  }

  @Get('projects')
  listProjects(@CurrentAuth() auth: AuthContext) {
    return this.projects.list(auth);
  }

  @Get('projects/:id')
  projectDetail(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.projects.detail(auth, id);
  }

  @Patch('projects/:id')
  updateProject(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateProjectSchema)) body: UpdateProjectInput,
  ) {
    return this.projects.update(auth, id, body);
  }

  @Post('projects/:id/versions')
  createProjectVersion(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(createProjectVersionSchema)) body: CreateProjectVersionInput,
  ) {
    return this.projects.createVersion(auth, id, body);
  }

  @Post('projects/:id/tasks')
  createTask(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(createTaskSchema)) body: CreateTaskInput,
  ) {
    return this.projects.createTask(auth, id, body);
  }

  @Get('projects/:id/timeline')
  projectTimeline(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Query(new ZodValidationPipe(timelineQuerySchema)) query: TimelineQueryInput,
  ) {
    return this.projects.timeline(auth, id, query.limit);
  }

  @Get('tasks/:id')
  taskDetail(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.projects.taskDetail(auth, id);
  }

  @Patch('tasks/:id')
  updateTask(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateTaskSchema)) body: UpdateTaskInput,
  ) {
    return this.projects.updateTask(auth, id, body);
  }

  @Post('tasks/:id/comments')
  addTaskComment(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(taskCommentSchema)) body: TaskCommentInput,
  ) {
    return this.projects.addTaskComment(auth, id, body);
  }

  /* ------------------------------ 文档库 ------------------------------ */

  @Post('docs/spaces')
  createDocSpace(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createDocSpaceSchema)) body: CreateDocSpaceInput,
  ) {
    return this.docs.createSpace(auth, body);
  }

  @Post('docs/folders')
  createDocFolder(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createDocFolderSchema)) body: CreateDocFolderInput,
  ) {
    return this.docs.createFolder(auth, body);
  }

  @Put('docs/folders/:id/permissions')
  setDocFolderPermissions(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(setDocFolderPermissionsSchema)) body: SetDocFolderPermissionsInput,
  ) {
    return this.docs.setFolderPermissions(auth, id, body);
  }

  @Get('docs/tree')
  docTree(@CurrentAuth() auth: AuthContext) {
    return this.docs.tree(auth);
  }

  @Get('docs/documents')
  listDocuments(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(docListQuerySchema)) query: DocListQueryInput,
  ) {
    return this.docs.listDocuments(auth, query);
  }

  @Post('docs/documents')
  registerDocument(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createDocDocumentSchema)) body: CreateDocDocumentInput,
  ) {
    return this.docs.registerDocument(auth, body);
  }

  @Get('docs/documents/:id')
  documentDetail(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.docs.detailDocument(auth, id);
  }

  @Get('docs/documents/:id/versions')
  documentVersions(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.docs.listVersions(auth, id);
  }

  @Post('docs/documents/:id/versions')
  addDocumentVersion(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(createDocVersionSchema)) body: CreateDocVersionInput,
  ) {
    return this.docs.addVersion(auth, id, body);
  }

  @Get('docs/documents/:id/preview')
  previewDocument(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Query('version') version?: string,
  ) {
    return this.docs.preview(auth, id, parseOptionalVersion(version));
  }

  @Get('docs/documents/:id/content')
  async contentDocument(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Query('version') version: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    const file = await this.docs.content(auth, id, parseOptionalVersion(version));
    return this.sendFile(reply, file.filename, file.mimeType, file.buffer, 'private, no-store');
  }

  @Post('docs/documents/:id/shares')
  createShare(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(createDocShareSchema)) body: CreateDocShareInput,
  ) {
    return this.docs.createShare(auth, id, body);
  }

  @Delete('docs/shares/:id')
  revokeShare(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.docs.revokeShare(auth, id);
  }

  private sendFile(
    reply: FastifyReply,
    filename: string,
    mimeType: string,
    buffer: Buffer,
    cacheControl: string,
  ) {
    const isImage = mimeType.toLowerCase().startsWith('image/');
    const disposition = isImage
      ? contentDisposition(filename).replace(/^attachment;/, 'inline;')
      : contentDisposition(filename);
    return reply
      .header('content-type', mimeType)
      .header('content-length', String(buffer.length))
      .header('content-disposition', disposition)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', 'sandbox')
      .header('cache-control', cacheControl)
      .send(buffer);
  }
}

@Controller('public/doc-shares')
export class PublicDocSharesController {
  constructor(@Inject(CollabDocLibraryService) private readonly docs: CollabDocLibraryService) {}

  @Public()
  @Get(':token')
  preview(@Param('token') token: string) {
    return this.docs.publicPreview(token);
  }

  @Public()
  @Get(':token/content')
  async content(@Param('token') token: string, @Res() reply: FastifyReply) {
    const file = await this.docs.publicContent(token);
    const isImage = file.mimeType.toLowerCase().startsWith('image/');
    const disposition = isImage
      ? contentDisposition(file.filename).replace(/^attachment;/, 'inline;')
      : contentDisposition(file.filename);
    return reply
      .header('content-type', file.mimeType)
      .header('content-length', String(file.buffer.length))
      .header('content-disposition', disposition)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', 'sandbox')
      .header('cache-control', 'no-store')
      .send(file.buffer);
  }
}