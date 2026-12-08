import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { connect } from 'node:net';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { upgradeJobs } from '../../common/db/schema/system';
import { env } from '../../common/config/env';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { ATLAS_LICENSE_PUBLIC_KEY, verifyDetachedSignature } from './license.crypto';
import type { UpgradeUploadInitDto } from './system.operations.schemas';

const MAX_PART_BYTES = 8 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 4 * 1024 * 1024 * 1024;

export const UPGRADE_AGENT_TOKEN = 'ATLAS_UPGRADE_AGENT';

export interface UpgradeAgent {
  apply(input: {
    jobId: string;
    packagePath: string;
    version?: string;
  }): Promise<{ accepted: boolean; message?: string }>;
}

export interface UpgradeUploadMeta {
  uploadId: string;
  userId: string;
  filename: string;
  totalSize: number;
  totalParts: number;
  sha256: string;
  signature: string;
  version?: string;
  createdAt: string;
  verified: boolean;
  packagePath?: string;
}

export interface UpgradeJobView {
  id: string;
  uploadId: string;
  version: string | null;
  status: string;
  stage: string;
  message: string | null;
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class UpgradeAgentClient implements UpgradeAgent {
  async apply(input: {
    jobId: string;
    packagePath: string;
    version?: string;
  }): Promise<{ accepted: boolean; message?: string }> {
    const socketPath = env.ATLAS_UPGRADER_SOCKET;
    return new Promise((resolve, reject) => {
      const socket = connect(socketPath);
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('atlas-upgrader 响应超时'));
      }, 5_000);
      let buffer = '';
      const fail = (error: Error) => {
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      };
      socket.setEncoding('utf8');
      socket.once('connect', () => {
        socket.write(`${JSON.stringify({ command: 'upgrade.apply', ...input })}\n`);
      });
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        if (buffer.includes('\n')) {
          clearTimeout(timer);
          socket.end();
          try {
            const response = JSON.parse(buffer.trim()) as {
              accepted?: boolean;
              message?: string;
            };
            resolve({ accepted: response.accepted === true, message: response.message });
          } catch (error) {
            reject(error instanceof Error ? error : new Error('atlas-upgrader 返回非法'));
          }
        }
      });
      socket.once('error', fail);
    });
  }
}

@Injectable()
export class UpgradeService {
  private readonly logger = new Logger(UpgradeService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(UPGRADE_AGENT_TOKEN) private readonly agent: UpgradeAgent,
  ) {}

  get upgradeDirectory(): string {
    return env.ATLAS_UPGRADE_DIR || join(process.cwd(), 'data', 'upgrades');
  }

  get partSize(): number {
    return MAX_PART_BYTES;
  }

  async initUpload(
    auth: AuthContext,
    input: UpgradeUploadInitDto,
  ): Promise<{
    uploadId: string;
    partSize: number;
    totalParts: number;
  }> {
    this.assertSuperAdmin(auth);
    if (input.totalSize > MAX_PACKAGE_BYTES) {
      throw new AppException(ERROR_CODES.FILE_TOO_LARGE, '升级包最大 4 GB', 413);
    }
    if (input.totalParts * MAX_PART_BYTES < input.totalSize) {
      throw new AppException(
        ERROR_CODES.SYS_UPGRADE_INVALID,
        '分片数量不足，单个分片最大 8 MB',
        400,
      );
    }
    const uploadId = randomUUID();
    const dir = this.uploadDirectory(uploadId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const meta: UpgradeUploadMeta = {
      uploadId,
      userId: auth.user.id,
      filename: basename(input.filename),
      totalSize: input.totalSize,
      totalParts: input.totalParts,
      sha256: input.sha256.toLowerCase(),
      signature: input.signature,
      version: input.version,
      createdAt: new Date().toISOString(),
      verified: false,
    };
    await writeFile(join(dir, 'meta.json'), JSON.stringify(meta, null, 2), { mode: 0o600 });
    await this.audit.tryRecord({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'system.upgrade.upload.init',
      targetType: 'upgrade_upload',
      targetId: uploadId,
      detail: {
        filename: meta.filename,
        totalSize: meta.totalSize,
        totalParts: meta.totalParts,
        sha256: meta.sha256,
        version: meta.version,
      },
      result: 'ok',
      ip: auth.session.ip,
    });
    return { uploadId, partSize: MAX_PART_BYTES, totalParts: input.totalParts };
  }

  async uploadPart(
    auth: AuthContext,
    uploadId: string,
    partNo: number,
    chunk: Buffer,
  ): Promise<{ uploadId: string; partNo: number; receivedBytes: number }> {
    this.assertSuperAdmin(auth);
    const meta = await this.readMeta(uploadId);
    if (meta.userId !== auth.user.id) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '不能续传其他管理员的升级包', 403);
    }
    if (!Number.isInteger(partNo) || partNo < 1 || partNo > meta.totalParts) {
      throw new AppException(ERROR_CODES.SYS_UPGRADE_INVALID, '分片序号非法', 400);
    }
    if (chunk.length === 0 || chunk.length > MAX_PART_BYTES) {
      throw new AppException(ERROR_CODES.FILE_TOO_LARGE, '单个升级分片必须为 1 B–8 MB', 413);
    }
    await writeFile(join(this.uploadDirectory(uploadId), partName(partNo)), chunk, {
      mode: 0o600,
    });
    return { uploadId, partNo, receivedBytes: chunk.length };
  }

  async complete(
    auth: AuthContext,
    uploadId: string,
    suppliedSha?: string,
  ): Promise<UpgradeUploadMeta> {
    this.assertSuperAdmin(auth);
    const meta = await this.readMeta(uploadId);
    if (meta.userId !== auth.user.id) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '不能完成其他管理员的升级包', 403);
    }
    const dir = this.uploadDirectory(uploadId);
    const parts = await readdir(dir);
    for (let partNo = 1; partNo <= meta.totalParts; partNo += 1) {
      if (!parts.includes(partName(partNo))) {
        throw new AppException(
          ERROR_CODES.SYS_UPGRADE_INVALID,
          `升级包分片不完整，缺少第 ${partNo}/${meta.totalParts} 片`,
          409,
        );
      }
    }

    const packagePath = join(dir, 'package.bin');
    const hash = createHash('sha256');
    await new Promise<void>((resolve, reject) => {
      const output = createWriteStream(packagePath, { mode: 0o600 });
      output.on('error', reject);
      output.on('finish', resolve);
      let index = 1;
      const appendNext = () => {
        if (index > meta.totalParts) {
          output.end();
          return;
        }
        const input = createReadStream(join(dir, partName(index)));
        input.on('error', reject);
        input.on('data', (chunk: string | Buffer) => hash.update(chunk));
        input.on('end', () => {
          index += 1;
          appendNext();
        });
        input.pipe(output, { end: false });
      };
      appendNext();
    });

    const actualSha = hash.digest('hex');
    if (suppliedSha && suppliedSha.toLowerCase() !== actualSha) {
      await rm(packagePath, { force: true });
      throw new AppException(ERROR_CODES.SYS_UPGRADE_INVALID, '升级包 SHA-256 校验失败', 409);
    }
    if (actualSha !== meta.sha256) {
      await rm(packagePath, { force: true });
      throw new AppException(ERROR_CODES.SYS_UPGRADE_INVALID, '升级包 SHA-256 校验失败', 409);
    }
    const publicKey = env.ATLAS_UPGRADE_PUBLIC_KEY || ATLAS_LICENSE_PUBLIC_KEY;
    if (!verifyDetachedSignature(Buffer.from(actualSha, 'utf8'), meta.signature, publicKey)) {
      await rm(packagePath, { force: true });
      await this.audit.tryRecord({
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        channel: auth.via,
        action: 'system.upgrade.upload.complete',
        targetType: 'upgrade_upload',
        targetId: uploadId,
        detail: { sha256: actualSha, reason: 'signature_invalid' },
        result: 'failed',
        ip: auth.session.ip,
      });
      throw new AppException(ERROR_CODES.SYS_UPGRADE_INVALID, '升级包 Ed25519 签名校验失败', 409);
    }
    const verified: UpgradeUploadMeta = {
      ...meta,
      sha256: actualSha,
      verified: true,
      packagePath,
    };
    await writeFile(join(dir, 'verified.json'), JSON.stringify(verified, null, 2), {
      mode: 0o600,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'system.upgrade.upload.complete',
      targetType: 'upgrade_upload',
      targetId: uploadId,
      detail: { sha256: actualSha, version: meta.version, filename: meta.filename },
      result: 'ok',
      ip: auth.session.ip,
    });
    return verified;
  }

  async apply(auth: AuthContext, uploadId: string): Promise<UpgradeJobView> {
    this.assertSuperAdmin(auth);
    const meta = await this.readMeta(uploadId);
    if (!meta.verified || !meta.packagePath || !existsSync(meta.packagePath)) {
      throw new AppException(ERROR_CODES.SYS_UPGRADE_INVALID, '升级包尚未完成验签', 409);
    }
    const [job] = await this.db
      .insert(upgradeJobs)
      .values({
        tenantId: auth.tenant.id,
        uploadId,
        packagePath: meta.packagePath,
        version: meta.version,
        status: 'queued',
        stage: 'queued',
        createdBy: auth.user.id,
        message: '等待宿主机 atlas-upgrader 接单',
      })
      .returning();
    if (!job) throw new AppException(ERROR_CODES.INTERNAL_ERROR, '升级任务创建失败', 500);

    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'system.upgrade.apply',
      targetType: 'upgrade_job',
      targetId: job.id,
      detail: { uploadId, version: meta.version, sha256: meta.sha256 },
      result: 'ok',
      ip: auth.session.ip,
    });

    try {
      const response = await this.agent.apply({
        jobId: job.id,
        packagePath: meta.packagePath,
        version: meta.version,
      });
      if (!response.accepted) {
        throw new Error(response.message || '宿主机 atlas-upgrader 拒绝接单');
      }
      await this.db
        .update(upgradeJobs)
        .set({
          status: 'running',
          stage: 'dispatched',
          message: response.message || '宿主机升级代理已接单',
          updatedAt: new Date(),
        })
        .where(eq(upgradeJobs.id, job.id));
      return this.getJobById(auth.tenant.id, job.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.db
        .update(upgradeJobs)
        .set({
          status: 'failed',
          stage: 'dispatch_failed',
          message: message.slice(0, 2000),
          updatedAt: new Date(),
        })
        .where(eq(upgradeJobs.id, job.id));
      throw new AppException(
        ERROR_CODES.SYS_UPGRADE_UNAVAILABLE,
        `无法连接宿主机升级代理：${message}`,
        503,
      );
    }
  }

  async getJob(auth: AuthContext, jobId: string): Promise<UpgradeJobView> {
    this.assertSuperAdmin(auth);
    return this.getJobById(auth.tenant.id, jobId);
  }

  async listJobs(auth: AuthContext): Promise<UpgradeJobView[]> {
    this.assertSuperAdmin(auth);
    const rows = await this.db
      .select()
      .from(upgradeJobs)
      .where(eq(upgradeJobs.tenantId, auth.tenant.id))
      .orderBy(desc(upgradeJobs.createdAt))
      .limit(30);
    return Promise.all(rows.map((row) => this.syncStatus(row)));
  }

  async version(auth: AuthContext): Promise<Record<string, unknown>> {
    this.assertSuperAdmin(auth);
    let postgresVersion: string | null = null;
    try {
      const result = await this.db.execute<{ version: string }>(sql`select version() as version`);
      postgresVersion = result.rows[0]?.version ?? null;
    } catch {
      postgresVersion = null;
    }
    return {
      appVersion: env.APP_VERSION,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      postgresVersion,
      upgradeAgentSocket: env.ATLAS_UPGRADER_SOCKET,
      openclawConfigured: Boolean(env.OPENCLAW_GATEWAY_URL),
      checkedAt: new Date().toISOString(),
    };
  }

  private async getJobById(tenantId: string, jobId: string): Promise<UpgradeJobView> {
    const [row] = await this.db
      .select()
      .from(upgradeJobs)
      .where(and(eq(upgradeJobs.tenantId, tenantId), eq(upgradeJobs.id, jobId)))
      .limit(1);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '升级任务不存在', 404);
    return this.syncStatus(row);
  }

  /** atlas-upgrader 将阶段进度写入宿主目录，Atlas 轮询时幂等同步到数据库。 */
  private async syncStatus(row: typeof upgradeJobs.$inferSelect): Promise<UpgradeJobView> {
    const statusPath = join(this.upgradeDirectory, 'jobs', `${row.id}.json`);
    if (existsSync(statusPath)) {
      try {
        const raw = JSON.parse(await readFile(statusPath, 'utf8')) as {
          status?: string;
          stage?: string;
          message?: string;
        };
        const statuses = ['queued', 'running', 'succeeded', 'failed', 'rolled_back'];
        const status = raw.status && statuses.includes(raw.status) ? raw.status : row.status;
        const stage = raw.stage?.slice(0, 100) || row.stage;
        const message = raw.message?.slice(0, 2000) ?? row.message;
        if (status !== row.status || stage !== row.stage || message !== row.message) {
          await this.db
            .update(upgradeJobs)
            .set({ status, stage, message, updatedAt: new Date() })
            .where(eq(upgradeJobs.id, row.id));
          return {
            ...this.toView(row),
            status,
            stage,
            message,
            updatedAt: new Date().toISOString(),
          };
        }
      } catch (error) {
        this.logger.warn(
          `读取升级状态失败 job=${row.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return this.toView(row);
  }

  private toView(row: typeof upgradeJobs.$inferSelect): UpgradeJobView {
    return {
      id: row.id,
      uploadId: row.uploadId,
      version: row.version,
      status: row.status,
      stage: row.stage,
      message: row.message,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async readMeta(uploadId: string): Promise<UpgradeUploadMeta> {
    const dir = this.uploadDirectory(uploadId);
    try {
      const raw = JSON.parse(await readFile(join(dir, 'verified.json'), 'utf8'));
      if (raw?.uploadId === uploadId && raw?.verified === true) {
        return raw as UpgradeUploadMeta;
      }
    } catch {
      // 未完成验签时读取上传元数据。
    }
    try {
      const raw = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as UpgradeUploadMeta;
      if (raw?.uploadId !== uploadId) throw new Error('uploadId 不匹配');
      return raw;
    } catch {
      throw new AppException(ERROR_CODES.NOT_FOUND, '升级上传会话不存在', 404);
    }
  }

  private uploadDirectory(uploadId: string): string {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)
    ) {
      throw new AppException(ERROR_CODES.SYS_UPGRADE_INVALID, '升级上传 ID 非法', 400);
    }
    return join(this.upgradeDirectory, 'uploads', uploadId);
  }

  private assertSuperAdmin(auth: AuthContext): void {
    if (!auth.user.isSuperAdmin && !auth.currentUser.permissions.includes('*')) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅超级管理员可管理在线升级', 403);
    }
  }
}

function partName(partNo: number): string {
  return `part-${String(partNo).padStart(5, '0')}`;
}
