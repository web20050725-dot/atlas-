import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { BackupService } from './backup.service';
import { MonitorService } from './monitor.service';
import { UpgradeService } from './upgrade.service';
import {
  backupSettingsSchema,
  createBackupSchema,
  restoreBackupSchema,
  upgradeApplySchema,
  upgradeCompleteSchema,
  upgradeUploadInitSchema,
  type BackupSettingsDto,
  type CreateBackupDto,
  type RestoreBackupDto,
  type UpgradeApplyDto,
  type UpgradeCompleteDto,
  type UpgradeUploadInitDto,
} from './system.operations.schemas';

@Controller('system')
export class SystemOperationsController {
  constructor(
    @Inject(BackupService) private readonly backups: BackupService,
    @Inject(UpgradeService) private readonly upgrades: UpgradeService,
    @Inject(MonitorService) private readonly monitor: MonitorService,
  ) {}

  @Get('backups')
  async listBackups(@CurrentAuth() auth: AuthContext) {
    return { items: await this.backups.list(auth.tenant.id) };
  }

  @Post('backups')
  @HttpCode(201)
  async createBackup(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createBackupSchema)) _body: CreateBackupDto,
  ) {
    return this.backups.createForAuth(auth);
  }

  @Get('backups/:id/download')
  async downloadBackup(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Res() reply: FastifyReply,
  ) {
    const file = await this.backups.downloadPath(auth.tenant.id, id);
    return reply
      .header('content-type', 'application/gzip')
      .header('content-disposition', `attachment; filename="${file.filename}"`)
      .header('cache-control', 'private, no-store')
      .send(this.backups.createReadStream(file.path));
  }

  @Post('backups/:id/restore')
  @HttpCode(200)
  async restoreBackup(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(restoreBackupSchema)) body: RestoreBackupDto,
  ) {
    return this.backups.restoreBackup(auth, id, body.password);
  }

  @Get('settings/backup')
  async getBackupSettings(@CurrentAuth() auth: AuthContext) {
    return this.backups.getSettings(auth.tenant.id);
  }

  @Put('settings/backup')
  async updateBackupSettings(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(backupSettingsSchema)) body: BackupSettingsDto,
  ) {
    return this.backups.updateSettings(auth, body);
  }

  @Get('version')
  async version(@CurrentAuth() auth: AuthContext) {
    return this.upgrades.version(auth);
  }

  @Post('upgrade/uploads')
  @HttpCode(201)
  async initUpgradeUpload(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(upgradeUploadInitSchema)) body: UpgradeUploadInitDto,
  ) {
    return this.upgrades.initUpload(auth, body);
  }

  @Put('upgrade/uploads/:uploadId/:partNo')
  @HttpCode(200)
  async uploadUpgradePart(
    @CurrentAuth() auth: AuthContext,
    @Param('uploadId') uploadId: string,
    @Param('partNo') partNoRaw: string,
    @Body() chunk: Buffer,
  ) {
    const partNo = Number(partNoRaw);
    if (!Number.isInteger(partNo)) {
      throw new AppException(ERROR_CODES.SYS_UPGRADE_INVALID, '分片序号非法', 400);
    }
    if (!Buffer.isBuffer(chunk)) {
      throw new AppException(
        ERROR_CODES.SYS_UPGRADE_INVALID,
        '升级分片必须使用 application/octet-stream 原始字节上传',
        415,
      );
    }
    return this.upgrades.uploadPart(auth, uploadId, partNo, chunk);
  }

  @Post('upgrade/uploads/:uploadId/complete')
  @HttpCode(200)
  async completeUpgradeUpload(
    @CurrentAuth() auth: AuthContext,
    @Param('uploadId') uploadId: string,
    @Body(new ZodValidationPipe(upgradeCompleteSchema)) body: UpgradeCompleteDto,
  ) {
    return this.upgrades.complete(auth, uploadId, body.sha256);
  }

  @Post('upgrade/apply')
  @HttpCode(202)
  async applyUpgrade(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(upgradeApplySchema)) body: UpgradeApplyDto,
  ) {
    return this.upgrades.apply(auth, body.uploadId);
  }

  @Get('upgrade/jobs')
  async listUpgradeJobs(@CurrentAuth() auth: AuthContext) {
    return { items: await this.upgrades.listJobs(auth) };
  }

  @Get('upgrade/jobs/:jobId')
  async getUpgradeJob(@CurrentAuth() auth: AuthContext, @Param('jobId') jobId: string) {
    return this.upgrades.getJob(auth, jobId);
  }

  @Get('metrics')
  async metrics(@CurrentAuth() auth: AuthContext) {
    return this.monitor.getMetrics(auth);
  }

  @Post('diagnostics/export')
  async exportDiagnostics(@CurrentAuth() auth: AuthContext, @Res() reply: FastifyReply) {
    const file = await this.monitor.exportDiagnostics(auth);
    return reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${file.filename}"`)
      .header('cache-control', 'private, no-store')
      .send(file.buffer);
  }
}
