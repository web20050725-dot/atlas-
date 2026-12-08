import { statfs } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { and, count, desc, eq, gt, ne, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { auditLogs } from '../../common/db/schema/report';
import { backupRecords } from '../../common/db/schema/system';
import { channelAccounts } from '../../common/db/schema/channel';
import { userSessions } from '../../common/db/schema/auth';
import { env } from '../../common/config/env';
import type { AuthContext } from '../auth/auth.types';
import { LicenseService } from './license.service';

@Injectable()
export class MonitorService implements OnModuleDestroy {
  private readonly logger = new Logger(MonitorService.name);
  private readonly queues: Queue[] = [];

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(LicenseService) private readonly licenses: LicenseService,
  ) {}

  async getMetrics(auth: AuthContext): Promise<Record<string, unknown>> {
    this.assertAdmin(auth);
    const now = new Date();
    const since = new Date(now.getTime() - 24 * 60 * 60 * 1_000);

    const [online] = await this.db
      .select({ value: count() })
      .from(userSessions)
      .where(
        and(
          gt(userSessions.lastActiveAt, new Date(now.getTime() - 15 * 60 * 1_000)),
          gt(userSessions.expiresAt, now),
          sql`${userSessions.revokedAt} is null`,
        ),
      );
    const [errors] = await this.db
      .select({ value: count() })
      .from(auditLogs)
      .where(and(gt(auditLogs.ts, since), ne(auditLogs.result, 'ok')));
    const [lastBackup] = await this.db
      .select({
        id: backupRecords.id,
        filename: backupRecords.filename,
        status: backupRecords.status,
        createdAt: backupRecords.createdAt,
      })
      .from(backupRecords)
      .where(eq(backupRecords.tenantId, auth.tenant.id))
      .orderBy(desc(backupRecords.createdAt))
      .limit(1);
    const channels = await this.db
      .select({
        channelType: channelAccounts.channelType,
        status: channelAccounts.status,
        count: count(),
      })
      .from(channelAccounts)
      .where(eq(channelAccounts.tenantId, auth.tenant.id))
      .groupBy(channelAccounts.channelType, channelAccounts.status);
    const license = await this.licenses.getStatus(auth.tenant.id, now);
    const disk = await this.diskUsage();
    const queue = await this.queueCounts();

    return {
      onlineUsers: Number(online?.value ?? 0),
      queueBacklog: queue.total,
      queue: queue.detail,
      errors24h: Number(errors?.value ?? 0),
      disk,
      lastBackup: lastBackup
        ? {
            id: lastBackup.id,
            filename: lastBackup.filename,
            status: lastBackup.status,
            createdAt: lastBackup.createdAt.toISOString(),
          }
        : null,
      channels,
      license: {
        mode: license.mode,
        maxActiveUsers: license.maxActiveUsers,
        activeHumanUsers: license.activeHumanUsers,
        expiresAt: license.expiresAt,
        daysRemaining: license.daysRemaining,
      },
      checkedAt: now.toISOString(),
    };
  }

  async exportDiagnostics(auth: AuthContext): Promise<{ filename: string; buffer: Buffer }> {
    this.assertAdmin(auth);
    const metrics = await this.getMetrics(auth);
    const since = new Date(Date.now() - 24 * 60 * 60 * 1_000);
    const errors = await this.db
      .select({
        ts: auditLogs.ts,
        action: auditLogs.action,
        result: auditLogs.result,
        traceId: auditLogs.traceId,
      })
      .from(auditLogs)
      .where(and(gt(auditLogs.ts, since), ne(auditLogs.result, 'ok')))
      .orderBy(desc(auditLogs.ts))
      .limit(200);
    const backups = await this.db
      .select({
        filename: backupRecords.filename,
        status: backupRecords.status,
        sizeBytes: backupRecords.sizeBytes,
        createdAt: backupRecords.createdAt,
      })
      .from(backupRecords)
      .where(eq(backupRecords.tenantId, auth.tenant.id))
      .orderBy(desc(backupRecords.createdAt))
      .limit(10);
    const payload = {
      format: 'atlas-diagnostics-v1',
      generatedAt: new Date().toISOString(),
      appVersion: env.APP_VERSION,
      metrics,
      recentErrors: errors.map((row) => ({
        ts: row.ts.toISOString(),
        action: row.action,
        result: row.result,
        traceId: row.traceId,
      })),
      recentBackups: backups.map((row) => ({
        filename: row.filename,
        status: row.status,
        sizeBytes: Number(row.sizeBytes),
        createdAt: row.createdAt.toISOString(),
      })),
      redaction: '不包含业务记录、密钥、密码、令牌、IP 与请求正文',
    };
    const filename = `atlas-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    return { filename, buffer: Buffer.from(JSON.stringify(payload, null, 2), 'utf8') };
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.queues.map((queue) => queue.close().catch(() => undefined)));
  }

  private async diskUsage(): Promise<{
    path: string;
    totalBytes: number;
    freeBytes: number;
    usedPercent: number;
  }> {
    const path =
      env.ATLAS_BACKUP_DIR && existsSync(env.ATLAS_BACKUP_DIR)
        ? env.ATLAS_BACKUP_DIR
        : process.cwd();
    try {
      const info = await statfs(path);
      const totalBytes = Number(info.blocks) * Number(info.bsize);
      const freeBytes = Number(info.bavail) * Number(info.bsize);
      const usedPercent = totalBytes > 0 ? ((totalBytes - freeBytes) / totalBytes) * 100 : 0;
      return {
        path,
        totalBytes,
        freeBytes,
        usedPercent: Math.round(usedPercent * 10) / 10,
      };
    } catch {
      return { path, totalBytes: 0, freeBytes: 0, usedPercent: 0 };
    }
  }

  private async queueCounts(): Promise<{
    total: number;
    detail: Record<string, number>;
    redisAvailable: boolean;
  }> {
    if (!env.REDIS_URL) {
      return { total: 0, detail: {}, redisAvailable: false };
    }
    try {
      const url = new URL(env.REDIS_URL);
      const connection = {
        host: url.hostname,
        port: Number(url.port || 6379),
        username: url.username || undefined,
        password: url.password || undefined,
        db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
      };
      const detail: Record<string, number> = {};
      for (const name of ['domain-events', 'kb']) {
        const queue = new Queue(name, { connection });
        this.queues.push(queue);
        const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
        detail[`${name}.waiting`] = counts.waiting ?? 0;
        detail[`${name}.active`] = counts.active ?? 0;
        detail[`${name}.delayed`] = counts.delayed ?? 0;
        detail[`${name}.failed`] = counts.failed ?? 0;
      }
      const total =
        (detail['domain-events.waiting'] ?? 0) +
        (detail['domain-events.delayed'] ?? 0) +
        (detail['kb.waiting'] ?? 0) +
        (detail['kb.delayed'] ?? 0);
      return { total, detail, redisAvailable: true };
    } catch (error) {
      this.logger.warn(
        `Redis 队列指标读取失败：${error instanceof Error ? error.message : String(error)}`,
      );
      return { total: 0, detail: {}, redisAvailable: false };
    }
  }

  private assertAdmin(auth: AuthContext): void {
    if (
      !auth.currentUser.isConfigAdmin &&
      !auth.currentUser.permissions.includes('*') &&
      !auth.user.isSuperAdmin
    ) {
      throw new AppException(
        ERROR_CODES.IAM_FORBIDDEN,
        '仅配置管理员或超级管理员可查看系统监控',
        403,
      );
    }
  }
}
