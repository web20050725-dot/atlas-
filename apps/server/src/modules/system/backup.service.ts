import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { backupRecords, systemSettings, tenants } from '../../common/db/schema/system';
import { env } from '../../common/config/env';
import { PasswordService } from '../../common/security/password.service';
import { ConfigService } from '../config/config.service';
import { AuditService } from '../audit/audit.service';
import { FILE_STORAGE, type FileStorage } from '../file/file.storage';
import type { AuthContext } from '../auth/auth.types';
import { backupSettingsSchema, type BackupSettingsDto } from './system.operations.schemas';

const execFileAsync = promisify(execFile);
const BACKUP_CATEGORY = 'backup';
const BACKUP_KEY = 'config';
const DEFAULT_SETTINGS: BackupSettingsDto = { schedule: '03:00', retention: 14 };

export interface BackupObjectEntry {
  key: string;
  file: string;
  sizeBytes: number;
  sha256: string;
  contentType: string;
}

export interface BackupManifest {
  formatVersion: 1;
  createdAt: string;
  appVersion: string;
  database: { file: string; sha256: string; sizeBytes: number };
  migration: string | null;
  /** MinIO 未配置时为 null；配置后必须完整导出，缺对象即备份失败。 */
  objects: { bucket: string; items: BackupObjectEntry[] } | null;
}

export interface BackupView {
  id: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  status: string;
  errorMessage: string | null;
  createdAt: string;
}

@Injectable()
export class BackupService {
  private readonly logger = new Logger(BackupService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  get backupDirectory(): string {
    return env.ATLAS_BACKUP_DIR || join(process.cwd(), 'data', 'backups');
  }

  async list(tenantId: string, limit = 30): Promise<BackupView[]> {
    const rows = await this.db
      .select()
      .from(backupRecords)
      .where(eq(backupRecords.tenantId, tenantId))
      .orderBy(desc(backupRecords.createdAt))
      .limit(Math.min(100, Math.max(1, limit)));
    return rows.map((row) => this.toView(row));
  }

  async getSettings(tenantId: string): Promise<BackupSettingsDto> {
    const [row] = await this.db
      .select({ value: systemSettings.valueJson })
      .from(systemSettings)
      .where(
        and(
          eq(systemSettings.tenantId, tenantId),
          eq(systemSettings.category, BACKUP_CATEGORY),
          eq(systemSettings.key, BACKUP_KEY),
        ),
      )
      .limit(1);
    const parsed = backupSettingsSchema.safeParse(row?.value ?? {});
    return parsed.success ? parsed.data : DEFAULT_SETTINGS;
  }

  /**
   * 备份计划属于配置，必须先落变更集草稿，由配置管理员 apply 后才写入
   * system_settings；这里绝不直写配置表。
   */
  async updateSettings(
    auth: AuthContext,
    input: BackupSettingsDto,
  ): Promise<{ settings: BackupSettingsDto; changeset: unknown }> {
    this.assertSuperAdmin(auth);
    const result = await this.config.create(auth, {
      title: '调整备份计划与保留份数',
      reason: '备份计划变更需经配置版本审计',
      ops: [
        {
          op: 'system.settings.update',
          category: BACKUP_CATEGORY,
          key: BACKUP_KEY,
          value: input as unknown as Record<string, unknown>,
        },
      ],
    });
    return { settings: input, changeset: result.changeset };
  }

  async createBackup(
    tenantId: string,
    userId: string | null,
    auditContext?: Pick<AuthContext, 'via' | 'session'>,
  ): Promise<BackupView> {
    await mkdir(this.backupDirectory, { recursive: true });
    const createdAt = new Date();
    const stamp = createdAt.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const id = randomUUID();
    const filename = `atlas-backup-${stamp}-${id.slice(0, 8)}.tar.gz`;
    const [record] = await this.db
      .insert(backupRecords)
      .values({
        id,
        tenantId,
        filename,
        sizeBytes: 0,
        sha256: '',
        status: 'running',
        createdBy: userId,
      })
      .returning();
    if (!record) throw new AppException(ERROR_CODES.SYS_BACKUP_FAILED, '备份任务创建失败', 500);

    const workDir = await mkdtemp(join(tmpdir(), 'atlas-backup-'));
    const archivePath = join(this.backupDirectory, filename);
    let keepArchive = false;
    try {
      const databaseUrl = env.DATABASE_MIGRATION_URL ?? env.DATABASE_URL;
      if (!databaseUrl) {
        throw new AppException(
          ERROR_CODES.SYS_BACKUP_FAILED,
          '未配置 DATABASE_URL，无法执行 PostgreSQL 备份',
          503,
        );
      }
      const dumpPath = join(workDir, 'atlas.dump');
      await execFileAsync(
        this.resolvePgBinary('pg_dump'),
        [
          '--format=custom',
          '--compress=6',
          '--no-owner',
          '--no-privileges',
          '--file',
          dumpPath,
          databaseUrl,
        ],
        { maxBuffer: 16 * 1024 * 1024, timeout: 30 * 60 * 1_000 },
      );
      const dumpStat = await stat(dumpPath);
      const dumpSha = await sha256File(dumpPath);
      let migration: string | null = null;
      try {
        const result = await this.db.execute<{ name: string }>(sql`
          select name from atlas_schema_migrations order by applied_at desc limit 1
        `);
        migration = result.rows[0]?.name ?? null;
      } catch {
        migration = null;
      }
      const objects = await this.exportObjects(workDir);
      const manifest: BackupManifest = {
        formatVersion: 1,
        createdAt: createdAt.toISOString(),
        appVersion: env.APP_VERSION,
        database: { file: 'atlas.dump', sha256: dumpSha, sizeBytes: dumpStat.size },
        migration,
        objects,
      };
      await writeFile(join(workDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
      await writeFile(join(workDir, 'manifest.sha256'), `${dumpSha}  atlas.dump\n`, 'utf8');
      await execFileAsync('tar', ['-czf', archivePath, '-C', workDir, '.'], {
        maxBuffer: 16 * 1024 * 1024,
        timeout: 30 * 60 * 1_000,
      });
      const archiveStat = await stat(archivePath);
      const archiveSha = await sha256File(archivePath);
      await this.db
        .update(backupRecords)
        .set({
          sizeBytes: archiveStat.size,
          sha256: archiveSha,
          status: 'completed',
          errorMessage: null,
        })
        .where(eq(backupRecords.id, id));
      keepArchive = true;
      await this.cleanupByRetention(tenantId);
      if (auditContext) {
        await this.audit.tryRecord({
          tenantId,
          userId,
          channel: auditContext.via,
          action: 'system.backup.create',
          targetType: 'backup',
          targetId: id,
          detail: { filename, sizeBytes: archiveStat.size, sha256: archiveSha },
          result: 'ok',
          ip: auditContext.session.ip,
        });
      }
      return this.toView({
        ...record,
        sizeBytes: archiveStat.size,
        sha256: archiveSha,
        status: 'completed',
        errorMessage: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.db
        .update(backupRecords)
        .set({ status: 'failed', errorMessage: message.slice(0, 4000) })
        .where(eq(backupRecords.id, id));
      this.logger.error(`备份失败：${message}`);
      if (error instanceof AppException) throw error;
      throw new AppException(
        ERROR_CODES.SYS_BACKUP_FAILED,
        '备份失败，请检查数据库与备份目录',
        500,
      );
    } finally {
      await rm(workDir, { recursive: true, force: true });
      if (!keepArchive) await rm(archivePath, { force: true }).catch(() => undefined);
    }
  }

  async createForAuth(auth: AuthContext): Promise<BackupView> {
    this.assertSuperAdmin(auth);
    return this.createBackup(auth.tenant.id, auth.user.id, {
      via: auth.via,
      session: auth.session,
    });
  }

  async restoreBackup(
    auth: AuthContext,
    id: string,
    password: string,
  ): Promise<{ restored: true }> {
    this.assertSuperAdmin(auth);
    const valid = await this.passwords.verify(auth.user.passwordHash, password);
    if (!valid) {
      throw new AppException(ERROR_CODES.AUTH_INVALID_CREDENTIALS, '密码校验失败', 403);
    }
    const [record] = await this.db
      .select()
      .from(backupRecords)
      .where(and(eq(backupRecords.tenantId, auth.tenant.id), eq(backupRecords.id, id)))
      .limit(1);
    if (!record || record.status !== 'completed') {
      throw new AppException(ERROR_CODES.NOT_FOUND, '备份不存在或不可恢复', 404);
    }
    const archivePath = this.archivePath(record.filename);
    if (!existsSync(archivePath)) {
      throw new AppException(ERROR_CODES.SYS_BACKUP_FAILED, '备份归档文件不存在', 404);
    }
    const actualSha = await sha256File(archivePath);
    if (actualSha !== record.sha256) {
      throw new AppException(ERROR_CODES.SYS_BACKUP_FAILED, '备份归档 SHA-256 校验失败', 409);
    }
    const databaseUrl = env.DATABASE_MIGRATION_URL ?? env.DATABASE_URL;
    if (!databaseUrl) {
      throw new AppException(ERROR_CODES.SYS_BACKUP_FAILED, '未配置 DATABASE_URL，无法恢复', 503);
    }
    const workDir = await mkdtemp(join(tmpdir(), 'atlas-restore-'));
    try {
      await execFileAsync('tar', ['-xzf', archivePath, '-C', workDir], {
        maxBuffer: 16 * 1024 * 1024,
        timeout: 30 * 60 * 1_000,
      });
      const manifest = await readManifest(workDir);
      const dumpPath = join(workDir, manifest.database.file);
      const dumpSha = await sha256File(dumpPath);
      if (dumpSha !== manifest.database.sha256) {
        throw new AppException(ERROR_CODES.SYS_BACKUP_FAILED, '备份内数据库文件校验失败', 409);
      }
      await this.verifyObjectArchive(workDir, manifest);
      await execFileAsync(
        this.resolvePgBinary('pg_restore'),
        [
          '--clean',
          '--if-exists',
          '--no-owner',
          '--no-privileges',
          '--dbname',
          databaseUrl,
          dumpPath,
        ],
        { maxBuffer: 16 * 1024 * 1024, timeout: 30 * 60 * 1_000 },
      );
      await this.restoreObjects(workDir, manifest);
      await this.audit.record({
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        channel: auth.via,
        action: 'system.backup.restore',
        targetType: 'backup',
        targetId: id,
        detail: { filename: record.filename, migration: manifest.migration },
        result: 'ok',
        ip: auth.session.ip,
      });
      return { restored: true };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  async downloadPath(tenantId: string, id: string): Promise<{ path: string; filename: string }> {
    const [record] = await this.db
      .select()
      .from(backupRecords)
      .where(and(eq(backupRecords.tenantId, tenantId), eq(backupRecords.id, id)))
      .limit(1);
    if (!record || record.status !== 'completed') {
      throw new AppException(ERROR_CODES.NOT_FOUND, '备份不存在', 404);
    }
    const path = this.archivePath(record.filename);
    if (!existsSync(path)) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '备份归档文件不存在', 404);
    }
    return { path, filename: record.filename };
  }

  createReadStream(path: string) {
    return createReadStream(path);
  }

  /** worker 每分钟调用；按租户时区判断是否到达每日备份时间。 */
  async runDue(now = new Date()): Promise<number> {
    const tenantRows = await this.db
      .select({ id: tenants.id, timezone: tenants.timezone })
      .from(tenants)
      .where(eq(tenants.status, 'active'));
    let created = 0;
    for (const tenant of tenantRows) {
      const settings = await this.getSettings(tenant.id);
      const local = localClock(now, tenant.timezone);
      const [last] = await this.db
        .select({ createdAt: backupRecords.createdAt, status: backupRecords.status })
        .from(backupRecords)
        .where(eq(backupRecords.tenantId, tenant.id))
        .orderBy(desc(backupRecords.createdAt))
        .limit(1);
      if (last) {
        const lastLocalDay = localDay(last.createdAt, tenant.timezone);
        const today = localDay(now, tenant.timezone);
        if (lastLocalDay === today) continue;
      }
      if (local < settings.schedule) continue;
      try {
        await this.createBackup(tenant.id, null);
        created += 1;
      } catch (error) {
        this.logger.error(
          `定时备份失败 tenant=${tenant.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return created;
  }

  private s3Configured(): boolean {
    return Boolean(env.S3_ENDPOINT && env.S3_ACCESS_KEY && env.S3_SECRET_KEY);
  }

  /** MinIO 对象逐个落到 objects/ 下，manifest 记录原始 key 与 SHA-256；未配置则跳过。 */
  private async exportObjects(
    workDir: string,
  ): Promise<{ bucket: string; items: BackupObjectEntry[] } | null> {
    if (!this.s3Configured()) return null;
    const bucket = env.S3_BUCKET;
    const directory = join(workDir, 'objects');
    await mkdir(directory, { recursive: true });
    const stored = await this.storage.list(bucket);
    const items: BackupObjectEntry[] = [];
    for (const [index, object] of stored.entries()) {
      const file = `objects/${String(index).padStart(6, '0')}.bin`;
      const buffer = await this.storage.get(bucket, object.key);
      const path = join(workDir, file);
      await writeFile(path, buffer);
      items.push({
        key: object.key,
        file,
        sizeBytes: buffer.length,
        sha256: createHash('sha256').update(buffer).digest('hex'),
        contentType: object.contentType || 'application/octet-stream',
      });
    }
    return { bucket, items };
  }

  private async verifyObjectArchive(workDir: string, manifest: BackupManifest): Promise<void> {
    for (const item of manifest.objects?.items ?? []) {
      if (!/^objects\/[0-9]{6}\.bin$/.test(item.file)) {
        throw new AppException(ERROR_CODES.SYS_BACKUP_FAILED, '备份内对象路径非法', 409);
      }
      const path = join(workDir, item.file);
      if (!existsSync(path)) {
        throw new AppException(ERROR_CODES.SYS_BACKUP_FAILED, '备份内对象文件缺失', 409);
      }
      const actual = await sha256File(path);
      if (actual !== item.sha256) {
        throw new AppException(ERROR_CODES.SYS_BACKUP_FAILED, '备份内对象文件校验失败', 409);
      }
    }
  }

  private async restoreObjects(workDir: string, manifest: BackupManifest): Promise<void> {
    if (!manifest.objects) return;
    if (!this.s3Configured()) {
      throw new AppException(
        ERROR_CODES.SYS_BACKUP_FAILED,
        '备份包含 MinIO 对象但当前未配置对象存储，已停止恢复',
        503,
      );
    }
    for (const item of manifest.objects.items) {
      const buffer = await readFile(join(workDir, item.file));
      await this.storage.put(manifest.objects.bucket, item.key, buffer, item.contentType);
    }
  }

  private async cleanupByRetention(tenantId: string): Promise<void> {
    const settings = await this.getSettings(tenantId);
    const rows = await this.db
      .select({ id: backupRecords.id, filename: backupRecords.filename })
      .from(backupRecords)
      .where(and(eq(backupRecords.tenantId, tenantId), eq(backupRecords.status, 'completed')))
      .orderBy(desc(backupRecords.createdAt));
    for (const row of rows.slice(settings.retention)) {
      await rm(this.archivePath(row.filename), { force: true }).catch(() => undefined);
      await this.db.delete(backupRecords).where(eq(backupRecords.id, row.id));
    }
  }

  private archivePath(filename: string): string {
    if (basename(filename) !== filename || filename.includes('..')) {
      throw new AppException(ERROR_CODES.SYS_BACKUP_FAILED, '备份文件名非法', 500);
    }
    return join(this.backupDirectory, filename);
  }

  private resolvePgBinary(name: 'pg_dump' | 'pg_restore'): string {
    const explicit = process.env[name === 'pg_dump' ? 'PG_DUMP_BIN' : 'PG_RESTORE_BIN'];
    if (explicit && existsSync(explicit)) return explicit;
    const candidates = [
      `/usr/bin/${name}`,
      `/usr/local/bin/${name}`,
      `/opt/homebrew/bin/${name}`,
      `/opt/homebrew/opt/postgresql@14/bin/${name}`,
    ];
    return candidates.find((item) => existsSync(item)) ?? name;
  }

  private assertSuperAdmin(auth: AuthContext): void {
    if (!auth.user.isSuperAdmin && !auth.currentUser.permissions.includes('*')) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅超级管理员可执行备份与恢复', 403);
    }
  }

  private toView(row: typeof backupRecords.$inferSelect): BackupView {
    return {
      id: row.id,
      filename: row.filename,
      sizeBytes: Number(row.sizeBytes),
      sha256: row.sha256,
      status: row.status,
      errorMessage: row.errorMessage,
      createdAt: row.createdAt.toISOString(),
    };
  }
}

function localClock(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
}

function localDay(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(path);
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export async function readManifest(workDir: string): Promise<BackupManifest> {
  const raw = await readFile(join(workDir, 'manifest.json'), 'utf8');
  const parsed = JSON.parse(raw) as BackupManifest;
  if (
    parsed.formatVersion !== 1 ||
    !parsed.database?.file ||
    !parsed.database.sha256 ||
    basename(parsed.database.file) !== parsed.database.file
  ) {
    throw new AppException(ERROR_CODES.SYS_BACKUP_FAILED, '备份 manifest 非法', 409);
  }
  return parsed;
}

// 保留 node:crypto 的 createHash 名称，避免与 hashFactory 混淆。
void createHash;
