import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { licenses, tenants } from '../../common/db/schema/system';
import { users } from '../../common/db/schema/auth';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import {
  ATLAS_LICENSE_PUBLIC_KEY,
  daysBetween,
  LICENSE_PUBLIC_KEY_TOKEN,
  machineFingerprint,
  parseLicenseFile,
  type LicenseStatus,
} from './license.crypto';

const TRIAL_DAYS = 30;
const GRACE_DAYS = 14;
const TRIAL_MAX_USERS = 30;

@Injectable()
export class LicenseService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LICENSE_PUBLIC_KEY_TOKEN) private readonly publicKey: string,
  ) {}

  async getStatus(tenantId: string, now = new Date()): Promise<LicenseStatus> {
    const [tenant] = await this.db
      .select({ createdAt: tenants.createdAt })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!tenant) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '租户不存在', 404);
    }

    const [license] = await this.db
      .select()
      .from(licenses)
      .where(eq(licenses.tenantId, tenantId))
      .orderBy(desc(licenses.installedAt))
      .limit(1);

    const activeHumanUsers = await this.countActiveHumanUsers(tenantId);
    const fingerprint = machineFingerprint();

    if (!license) {
      const trialEndsAt = new Date(tenant.createdAt.getTime() + TRIAL_DAYS * 86_400_000);
      const graceEndsAt = new Date(trialEndsAt.getTime() + GRACE_DAYS * 86_400_000);
      const inTrial = now <= trialEndsAt;
      const inGrace = !inTrial && now <= graceEndsAt;
      return {
        mode: inTrial ? 'trial' : inGrace ? 'grace' : 'expired',
        customerName: null,
        maxActiveUsers: TRIAL_MAX_USERS,
        activeHumanUsers,
        enabledModules: ['*'],
        expiresAt: null,
        trialEndsAt: trialEndsAt.toISOString(),
        graceEndsAt: graceEndsAt.toISOString(),
        daysRemaining: daysBetween(now, trialEndsAt),
        expiringSoon: inTrial && daysBetween(now, trialEndsAt) <= 30,
        canWrite: inTrial || inGrace,
        canAddUsers: (inTrial || inGrace) && activeHumanUsers < TRIAL_MAX_USERS,
        machineFingerprint: fingerprint,
        licenseInstalledAt: null,
      };
    }

    const payload = license.payload as {
      customerName?: string;
      maxActiveUsers?: number;
      enabledModules?: string[];
      expiresAt?: string;
      machineFingerprint?: string;
    };
    const expiresAt = new Date(String(payload.expiresAt));
    const graceEndsAt = new Date(expiresAt.getTime() + GRACE_DAYS * 86_400_000);
    const fingerprintMismatch =
      Boolean(payload.machineFingerprint) && payload.machineFingerprint !== fingerprint;
    const validExpiry = !Number.isNaN(expiresAt.getTime());
    const mode =
      fingerprintMismatch || !validExpiry
        ? 'expired'
        : now <= expiresAt
          ? 'licensed'
          : now <= graceEndsAt
            ? 'grace'
            : 'expired';
    const maxActiveUsers = Math.max(1, Number(payload.maxActiveUsers ?? TRIAL_MAX_USERS));
    return {
      mode,
      customerName: payload.customerName ? String(payload.customerName) : null,
      maxActiveUsers,
      activeHumanUsers,
      enabledModules: Array.isArray(payload.enabledModules)
        ? payload.enabledModules.map(String)
        : ['*'],
      expiresAt: validExpiry ? expiresAt.toISOString() : null,
      trialEndsAt: null,
      graceEndsAt: validExpiry ? graceEndsAt.toISOString() : null,
      daysRemaining: validExpiry ? daysBetween(now, expiresAt) : 0,
      expiringSoon: mode === 'licensed' && daysBetween(now, expiresAt) <= 30,
      canWrite: mode === 'licensed' || mode === 'grace',
      canAddUsers: (mode === 'licensed' || mode === 'grace') && activeHumanUsers < maxActiveUsers,
      machineFingerprint: fingerprint,
      licenseInstalledAt: license.installedAt.toISOString(),
    };
  }

  async importLicense(auth: AuthContext, licenseKey: string): Promise<LicenseStatus> {
    this.assertSuperAdmin(auth);
    const parsed = parseLicenseFile(licenseKey, this.publicKey ?? ATLAS_LICENSE_PUBLIC_KEY);
    const fingerprint = machineFingerprint();
    if (parsed.payload.machineFingerprint && parsed.payload.machineFingerprint !== fingerprint) {
      throw new AppException(
        ERROR_CODES.SYS_LICENSE_INVALID,
        '授权文件绑定的机器指纹与当前主机不一致',
        400,
      );
    }
    if (new Date(parsed.payload.expiresAt).getTime() <= Date.now()) {
      // 允许导入已过期授权用于续期留档，但状态会立即落入宽限期/过期。
    }

    await this.db.insert(licenses).values({
      tenantId: auth.tenant.id,
      licenseKey: parsed.licenseKey,
      payload: parsed.payload,
      signature: parsed.signature,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'system.license.import',
      targetType: 'license',
      targetId: parsed.payload.customerName,
      detail: {
        maxActiveUsers: parsed.payload.maxActiveUsers,
        enabledModules: parsed.payload.enabledModules,
        expiresAt: parsed.payload.expiresAt,
        machineFingerprintBound: Boolean(parsed.payload.machineFingerprint),
      },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.getStatus(auth.tenant.id);
  }

  /** 宽限期结束后只阻断新建记录等写操作，查询与导出永远不受影响。 */
  async assertWriteAllowed(tenantId: string): Promise<void> {
    const status = await this.getStatus(tenantId);
    if (!status.canWrite) {
      throw new AppException(
        ERROR_CODES.SYS_LICENSE_EXPIRED,
        '授权已超过 14 天宽限期，当前仅允许查询与导出，禁止新建记录',
        403,
        { mode: status.mode, expiresAt: status.expiresAt },
      );
    }
  }

  /** 人头只统计 active 的人工员工；服务账号与已停用账号不占授权名额。 */
  async assertCanAddHumanUser(tenantId: string, count = 1): Promise<void> {
    const status = await this.getStatus(tenantId);
    if (!status.canWrite) {
      await this.assertWriteAllowed(tenantId);
    }
    if (status.activeHumanUsers + count > status.maxActiveUsers) {
      throw new AppException(
        ERROR_CODES.SYS_LICENSE_LIMIT_REACHED,
        `授权活跃人数上限为 ${status.maxActiveUsers} 人，本次操作后将超出上限，请先停用账号或导入更高规格授权`,
        403,
        {
          maxActiveUsers: status.maxActiveUsers,
          activeHumanUsers: status.activeHumanUsers,
          requested: count,
        },
      );
    }
  }

  async countActiveHumanUsers(tenantId: string): Promise<number> {
    const [row] = await this.db
      .select({ value: count() })
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.status, 'active'),
          eq(users.isServiceAccount, false),
        ),
      );
    return Number(row?.value ?? 0);
  }

  private assertSuperAdmin(auth: AuthContext): void {
    if (!auth.user.isSuperAdmin && !auth.currentUser.permissions.includes('*')) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅超级管理员可导入授权', 403);
    }
  }
}
