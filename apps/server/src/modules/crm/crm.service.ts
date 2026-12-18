import { Inject, Injectable, Logger } from '@nestjs/common';
import Decimal from 'decimal.js';
import { and, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { users } from '../../common/db/schema/auth';
import {
  crmFollowupReminders,
  crmLeadConversions,
  crmPoolLogs,
} from '../../common/db/schema/crm';
import { tenantPlugins } from '../../common/db/schema/inventory';
import { records } from '../../common/db/schema/meta';
import { employments, orgUnits } from '../../common/db/schema/org';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { IamService } from '../iam/iam.service';
import { NotificationService } from '../notify/notification.service';
import { RecordService } from '../record/record.service';
import type {
  CrmDuplicateCheckInput,
  CrmLeadConvertInput,
} from './crm.schemas';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CRM_OBJECTS = [
  'crm_lead',
  'crm_customer',
  'crm_contact',
  'crm_opportunity',
  'crm_followup',
  'crm_contract',
  'crm_payment',
  'crm_invoice',
] as const;
const OPPORTUNITY_STAGES = [
  { value: 'initial', label: '初步接触' },
  { value: 'qualification', label: '需求确认' },
  { value: 'proposal', label: '方案报价' },
  { value: 'negotiation', label: '商务谈判' },
  { value: 'won', label: '赢单' },
  { value: 'lost', label: '输单' },
] as const;

export interface CrmSettings {
  recycleDays: number;
  maxHold: number;
  autoRecycleEnabled: boolean;
  followupReminderEnabled: boolean;
}

const DEFAULT_SETTINGS: CrmSettings = {
  recycleDays: 30,
  maxHold: 50,
  autoRecycleEnabled: true,
  followupReminderEnabled: true,
};

function asData(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function asNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function asIsoDate(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function roundMoney(value: Decimal): number {
  return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

@Injectable()
export class CrmService {
  private readonly logger = new Logger(CrmService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(IamService) private readonly iam: IamService,
    @Inject(RecordService) private readonly records: RecordService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
  ) {}

  // ---------------------------------------------------------------- settings / enablement

  private parseSettings(raw: unknown): CrmSettings {
    const value = asData(raw);
    const recycleDays = Math.min(
      3650,
      Math.max(1, Math.round(asNumber(value.recycleDays, DEFAULT_SETTINGS.recycleDays))),
    );
    const maxHold = Math.min(
      1000,
      Math.max(1, Math.round(asNumber(value.maxHold, DEFAULT_SETTINGS.maxHold))),
    );
    return {
      recycleDays,
      maxHold,
      autoRecycleEnabled:
        typeof value.autoRecycleEnabled === 'boolean'
          ? value.autoRecycleEnabled
          : DEFAULT_SETTINGS.autoRecycleEnabled,
      followupReminderEnabled:
        typeof value.followupReminderEnabled === 'boolean'
          ? value.followupReminderEnabled
          : DEFAULT_SETTINGS.followupReminderEnabled,
    };
  }

  async getSettings(tenantId: string): Promise<CrmSettings> {
    const rows = await this.db
      .select({ settingsJson: tenantPlugins.settingsJson })
      .from(tenantPlugins)
      .where(and(eq(tenantPlugins.tenantId, tenantId), eq(tenantPlugins.code, 'plugin_crm')))
      .limit(1);
    if (!rows[0]) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        'CRM 插件尚未安装或启用，请先安装 crm_sales 模板与 plugin_crm 插件',
        409,
      );
    }
    return this.parseSettings(rows[0].settingsJson);
  }

  // ---------------------------------------------------------------- duplicate check

  async checkDuplicates(auth: AuthContext, input: CrmDuplicateCheckInput) {
    assertPermission(auth.currentUser, 'obj:crm_customer:read');
    assertPermission(auth.currentUser, 'obj:crm_lead:read');
    await this.getSettings(auth.tenant.id);
    const clauses = [];
    if (input.phone) {
      clauses.push(sql`${records.data}->>'phone' = ${input.phone}`);
    }
    if (input.taxNo) {
      clauses.push(sql`${records.data}->>'tax_no' = ${input.taxNo}`);
    }
    if (input.name) {
      const pattern = `%${input.name.replace(/[%_]/g, (char) => `\\${char}`)}%`;
      clauses.push(
        sql`(${records.data}->>'name' ILIKE ${pattern} OR ${records.data}->>'company_name' ILIKE ${pattern})`,
      );
    }
    const conditions = [
      eq(records.tenantId, auth.tenant.id),
      inArray(records.objectCode, ['crm_customer', 'crm_lead']),
      isNull(records.deletedAt),
      or(...clauses)!,
    ];
    if (input.excludeId) conditions.push(sql`${records.id} <> ${input.excludeId}`);
    const rows = await this.db
      .select({
        id: records.id,
        objectCode: records.objectCode,
        title: records.title,
        data: records.data,
      })
      .from(records)
      .where(and(...conditions))
      .orderBy(desc(records.updatedAt))
      .limit(20);
    const duplicates = rows.map((row) => {
      const data = asData(row.data);
      const matchedFields: string[] = [];
      if (input.phone && data.phone === input.phone) matchedFields.push('phone');
      if (input.taxNo && data.tax_no === input.taxNo) matchedFields.push('taxNo');
      if (
        input.name &&
        (String(data.name ?? '').toLowerCase().includes(input.name.toLowerCase()) ||
          String(data.company_name ?? '').toLowerCase().includes(input.name.toLowerCase()))
      ) {
        matchedFields.push('name');
      }
      return {
        objectCode: row.objectCode,
        recordId: row.id,
        title: row.title,
        matchedFields,
        phone: data.phone ?? null,
        poolStatus: row.objectCode === 'crm_customer' ? (data.pool_status ?? 'private') : null,
      };
    });
    return {
      count: duplicates.length,
      duplicates,
      checked: {
        phone: input.phone ?? null,
        name: input.name ?? null,
        taxNo: input.taxNo ?? null,
      },
    };
  }

  // ---------------------------------------------------------------- public pool

  async summary(auth: AuthContext) {
    assertPermission(auth.currentUser, 'obj:crm_lead:read');
    const settings = await this.getSettings(auth.tenant.id);
    const countRows = await this.db
      .select({ objectCode: records.objectCode, total: count() })
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          inArray(records.objectCode, [...CRM_OBJECTS]),
          isNull(records.deletedAt),
        ),
      )
      .groupBy(records.objectCode);
    const counts: Record<string, number> = {};
    for (const code of CRM_OBJECTS) counts[code] = 0;
    for (const row of countRows) counts[row.objectCode] = Number(row.total);

    const poolRows = await this.db
      .select({
        poolStatus: sql<string>`coalesce(${records.data}->>'pool_status', 'private')`,
        total: count(),
      })
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          eq(records.objectCode, 'crm_customer'),
          isNull(records.deletedAt),
        ),
      )
      .groupBy(sql`coalesce(${records.data}->>'pool_status', 'private')`);
    let publicCount = 0;
    let privateCount = 0;
    for (const row of poolRows) {
      if (row.poolStatus === 'public') publicCount = Number(row.total);
      else privateCount = Number(row.total);
    }
    const holdingsRows = await this.db
      .select({ total: count() })
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          eq(records.objectCode, 'crm_customer'),
          eq(records.ownerUserId, auth.currentUser.id),
          isNull(records.deletedAt),
          sql`coalesce(${records.data}->>'pool_status', 'private') = 'private'`,
        ),
      );
    return {
      enabled: true,
      counts,
      pool: { public: publicCount, private: privateCount },
      holdings: Number(holdingsRows[0]?.total ?? 0),
      maxHold: settings.maxHold,
      settings,
      recentLogs: await this.recentLogs(auth.tenant.id),
    };
  }

  private async recentLogs(tenantId: string, limit = 20) {
    const rows = await this.db
      .select()
      .from(crmPoolLogs)
      .where(eq(crmPoolLogs.tenantId, tenantId))
      .orderBy(desc(crmPoolLogs.createdAt))
      .limit(limit);
    const userIds = [
      ...new Set(
        rows
          .flatMap((row) => [row.actorId, row.fromUserId, row.toUserId])
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const names = new Map<string, string>();
    if (userIds.length > 0) {
      const userRows = await this.db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.tenantId, tenantId), inArray(users.id, userIds)));
      for (const row of userRows) names.set(row.id, row.name);
    }
    return rows.map((row) => ({
      id: row.id,
      recordId: row.recordId,
      action: row.action,
      fromUserId: row.fromUserId,
      fromUserName: row.fromUserId ? (names.get(row.fromUserId) ?? null) : null,
      toUserId: row.toUserId,
      toUserName: row.toUserId ? (names.get(row.toUserId) ?? null) : null,
      actorId: row.actorId,
      actorName: row.actorId ? (names.get(row.actorId) ?? null) : null,
      reason: row.reason,
      detail: row.detailJson,
      createdAt: row.createdAt,
    }));
  }

  async publicPool(auth: AuthContext) {
    assertPermission(auth.currentUser, 'obj:crm_customer:read');
    const settings = await this.getSettings(auth.tenant.id);
    const rows = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          eq(records.objectCode, 'crm_customer'),
          isNull(records.deletedAt),
          sql`${records.data}->>'pool_status' = 'public'`,
        ),
      )
      .orderBy(desc(records.updatedAt))
      .limit(200);
    const holdingsRows = await this.db
      .select({ total: count() })
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          eq(records.objectCode, 'crm_customer'),
          eq(records.ownerUserId, auth.currentUser.id),
          isNull(records.deletedAt),
          sql`coalesce(${records.data}->>'pool_status', 'private') = 'private'`,
        ),
      );
    return {
      items: rows.map((row) => ({
        id: row.id,
        title: row.title,
        serialNo: row.serialNo,
        data: row.data,
        version: row.version,
        updatedAt: row.updatedAt,
      })),
      holdings: Number(holdingsRows[0]?.total ?? 0),
      maxHold: settings.maxHold,
      recycleDays: settings.recycleDays,
      recentLogs: await this.recentLogs(auth.tenant.id),
    };
  }

  private async primaryOrgId(tenantId: string, userId: string): Promise<string | null> {
    const rows = await this.db
      .select({ orgUnitId: employments.orgUnitId })
      .from(employments)
      .where(
        and(
          eq(employments.tenantId, tenantId),
          eq(employments.userId, userId),
          isNull(employments.endAt),
        ),
      )
      .orderBy(desc(employments.isPrimary))
      .limit(1);
    return rows[0]?.orgUnitId ?? null;
  }

  async claim(auth: AuthContext, customerId: string) {
    assertPermission(auth.currentUser, 'obj:crm_customer:update');
    const settings = await this.getSettings(auth.tenant.id);
    const now = new Date();
    const nowIso = now.toISOString();
    const tenantId = auth.tenant.id;
    const userId = auth.currentUser.id;

    const result = await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`crm:claim:${tenantId}:${userId}`})::bigint)`,
      );
      const rows = await tx
        .select()
        .from(records)
        .where(
          and(
            eq(records.tenantId, tenantId),
            eq(records.id, customerId),
            eq(records.objectCode, 'crm_customer'),
            isNull(records.deletedAt),
          ),
        )
        .limit(1);
      const row = rows[0];
      if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '客户不存在', 404);
      const data = asData(row.data);
      if (data.pool_status !== 'public') {
        throw new AppException(
          ERROR_CODES.CRM_CUSTOMER_NOT_IN_POOL,
          '客户不在公海池，无法领取',
          409,
        );
      }
      const holdingRows = await tx
        .select({ total: count() })
        .from(records)
        .where(
          and(
            eq(records.tenantId, tenantId),
            eq(records.objectCode, 'crm_customer'),
            eq(records.ownerUserId, userId),
            isNull(records.deletedAt),
            sql`coalesce(${records.data}->>'pool_status', 'private') = 'private'`,
          ),
        );
      const holdings = Number(holdingRows[0]?.total ?? 0);
      if (holdings >= settings.maxHold) {
        throw new AppException(
          ERROR_CODES.CRM_HOLD_LIMIT_EXCEEDED,
          `个人持有客户已达上限 ${settings.maxHold} 个，请先释放部分客户`,
          409,
          { maxHold: settings.maxHold, holdings },
        );
      }
      const orgId = (await this.primaryOrgId(tenantId, userId)) ?? row.ownerOrgId;
      const nextData: Record<string, unknown> = {
        ...data,
        pool_status: 'private',
        owner: userId,
        claimed_at: nowIso,
        last_follow_at: nowIso,
        pool_entered_at: null,
        recycle_reason: null,
      };
      const updated = await tx
        .update(records)
        .set({
          data: nextData,
          ownerUserId: userId,
          ownerOrgId: orgId,
          version: row.version + 1,
          updatedBy: userId,
          updatedAt: now,
        })
        .where(
          and(
            eq(records.tenantId, tenantId),
            eq(records.id, customerId),
            eq(records.version, row.version),
            isNull(records.deletedAt),
          ),
        )
        .returning({ id: records.id });
      if (!updated[0]) {
        throw new AppException(ERROR_CODES.META_VERSION_CONFLICT, '客户记录已被修改，请重试', 409);
      }
      await tx.insert(crmPoolLogs).values({
        tenantId,
        recordId: customerId,
        action: 'claim',
        fromUserId: null,
        toUserId: userId,
        actorId: userId,
        reason: '领取公海客户',
        detailJson: { maxHold: settings.maxHold, holdingsBefore: holdings },
      });
      return {
        customer: {
          id: row.id,
          title: row.title,
          serialNo: row.serialNo,
          data: nextData,
          version: row.version + 1,
          ownerUserId: userId,
          ownerOrgId: orgId,
        },
        holdings: holdings + 1,
        maxHold: settings.maxHold,
      };
    });

    await this.auditRecord(auth, 'crm.customer.claim', customerId, {
      holdings: result.holdings,
      maxHold: result.maxHold,
    });
    return result;
  }

  async release(auth: AuthContext, customerId: string, reason?: string) {
    assertPermission(auth.currentUser, 'obj:crm_customer:update');
    await this.getSettings(auth.tenant.id);
    const tenantId = auth.tenant.id;
    const userId = auth.currentUser.id;
    const rows = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.id, customerId),
          eq(records.objectCode, 'crm_customer'),
          isNull(records.deletedAt),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '客户不存在', 404);
    const data = asData(row.data);
    if ((data.pool_status ?? 'private') !== 'private') {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '客户已在公海池', 409);
    }
    if (row.ownerUserId !== userId && !auth.currentUser.isConfigAdmin) {
      const plan = await this.iam.getDataScopePlan(tenantId, userId, 'crm_customer');
      const roles = plan.access.roleCodes ?? [];
      if (!roles.includes('sales_manager') && !roles.includes('gm')) {
        throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅客户负责人或销售经理可释放客户', 403);
      }
    }
    const now = new Date();
    const nowIso = now.toISOString();
    const releaseReason = reason?.trim() || '手动释放至公海池';
    const nextData: Record<string, unknown> = {
      ...data,
      pool_status: 'public',
      owner: null,
      pool_entered_at: nowIso,
      recycle_reason: releaseReason,
    };
    await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(records)
        .set({
          data: nextData,
          version: row.version + 1,
          updatedBy: userId,
          updatedAt: now,
        })
        .where(
          and(
            eq(records.tenantId, tenantId),
            eq(records.id, customerId),
            eq(records.version, row.version),
            isNull(records.deletedAt),
          ),
        )
        .returning({ id: records.id });
      if (!updated[0]) {
        throw new AppException(ERROR_CODES.META_VERSION_CONFLICT, '客户记录已被修改，请重试', 409);
      }
      await tx.insert(crmPoolLogs).values({
        tenantId,
        recordId: customerId,
        action: 'release',
        fromUserId: row.ownerUserId,
        toUserId: null,
        actorId: userId,
        reason: releaseReason,
        detailJson: {},
      });
    });
    await this.auditRecord(auth, 'crm.customer.release', customerId, { reason: releaseReason });
    return {
      customer: { id: row.id, title: row.title, data: nextData, version: row.version + 1 },
    };
  }

  /** Worker 60s 扫描：超期未跟进客户自动回收到公海池。 */
  async scanPublicPoolRecycle(now = new Date()): Promise<number> {
    const pluginRows = await this.db
      .select({
        tenantId: tenantPlugins.tenantId,
        settingsJson: tenantPlugins.settingsJson,
      })
      .from(tenantPlugins)
      .where(eq(tenantPlugins.code, 'plugin_crm'));
    let recycled = 0;
    for (const plugin of pluginRows) {
      const settings = this.parseSettings(plugin.settingsJson);
      if (!settings.autoRecycleEnabled) continue;
      const candidates = await this.db
        .select()
        .from(records)
        .where(
          and(
            eq(records.tenantId, plugin.tenantId),
            eq(records.objectCode, 'crm_customer'),
            isNull(records.deletedAt),
            sql`coalesce(${records.data}->>'pool_status', 'private') = 'private'`,
          ),
        );
      const thresholdMs = settings.recycleDays * 24 * 60 * 60 * 1000;
      for (const row of candidates) {
        const data = asData(row.data);
        const lastTouch =
          asIsoDate(data.last_follow_at) ?? asIsoDate(data.claimed_at) ?? row.updatedAt.toISOString();
        const lastTouchMs = new Date(lastTouch).getTime();
        if (!Number.isFinite(lastTouchMs) || now.getTime() - lastTouchMs <= thresholdMs) continue;
        try {
          const done = await this.db.transaction(async (tx) => {
            const nowIso = now.toISOString();
            const reason = `超期未跟进自动回收（${settings.recycleDays}天未跟进）`;
            const nextData: Record<string, unknown> = {
              ...data,
              pool_status: 'public',
              owner: null,
              pool_entered_at: nowIso,
              recycle_reason: reason,
            };
            const updated = await tx
              .update(records)
              .set({
                data: nextData,
                version: row.version + 1,
                updatedAt: now,
              })
              .where(
                and(
                  eq(records.tenantId, plugin.tenantId),
                  eq(records.id, row.id),
                  eq(records.version, row.version),
                  isNull(records.deletedAt),
                ),
              )
              .returning({ id: records.id });
            if (!updated[0]) return false;
            await tx.insert(crmPoolLogs).values({
              tenantId: plugin.tenantId,
              recordId: row.id,
              action: 'recycle',
              fromUserId: row.ownerUserId,
              toUserId: null,
              actorId: null,
              reason,
              detailJson: {
                recycleDays: settings.recycleDays,
                lastFollowAt: data.last_follow_at ?? null,
              },
            });
            return true;
          });
          if (done) recycled += 1;
        } catch (error) {
          this.logger.warn(
            `CRM 客户自动回收失败 record=${row.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    return recycled;
  }

  // ---------------------------------------------------------------- followup touch & reminder

  async touchCustomerFromFollowup(input: {
    customerId?: string;
    followUpAt?: string;
  }): Promise<Record<string, unknown>> {
    const customerId = input.customerId?.trim();
    if (!customerId || !UUID_PATTERN.test(customerId)) {
      return { updated: false, reason: 'missing_customer' };
    }
    const rows = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.id, customerId),
          eq(records.objectCode, 'crm_customer'),
          isNull(records.deletedAt),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) return { updated: false, reason: 'customer_not_found' };
    const data = asData(row.data);
    if ((data.pool_status ?? 'private') !== 'private') {
      return { updated: false, reason: 'customer_in_public_pool' };
    }
    const lastFollowAt = asIsoDate(input.followUpAt) ?? new Date().toISOString();
    const nextData = { ...data, last_follow_at: lastFollowAt };
    await this.db
      .update(records)
      .set({
        data: nextData,
        version: row.version + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(records.tenantId, row.tenantId), eq(records.id, row.id)));
    return { updated: true, customerId, lastFollowAt };
  }

  /** Worker 60s 扫描：到期客户跟进提醒，同一跟进记录仅发送一次。 */
  async scanFollowupReminders(now = new Date()): Promise<number> {
    const pluginRows = await this.db
      .select({
        tenantId: tenantPlugins.tenantId,
        settingsJson: tenantPlugins.settingsJson,
      })
      .from(tenantPlugins)
      .where(eq(tenantPlugins.code, 'plugin_crm'));
    let sent = 0;
    for (const plugin of pluginRows) {
      const settings = this.parseSettings(plugin.settingsJson);
      if (!settings.followupReminderEnabled) continue;
      const rows = await this.db
        .select()
        .from(records)
        .where(
          and(
            eq(records.tenantId, plugin.tenantId),
            eq(records.objectCode, 'crm_followup'),
            isNull(records.deletedAt),
            sql`${records.data}->>'next_follow_at' is not null`,
          ),
        );
      for (const row of rows) {
        const data = asData(row.data);
        if (data.remind_done === true) continue;
        const remindAtIso = asIsoDate(data.next_follow_at);
        if (!remindAtIso) continue;
        const remindAt = new Date(remindAtIso);
        if (remindAt.getTime() > now.getTime()) continue;
        const ownerUserId =
          typeof data.owner === 'string' && UUID_PATTERN.test(data.owner)
            ? data.owner
            : row.ownerUserId;
        if (!ownerUserId) continue;
        try {
          const inserted = await this.db
            .insert(crmFollowupReminders)
            .values({
              tenantId: plugin.tenantId,
              followupId: row.id,
              userId: ownerUserId,
              remindAt,
            })
            .onConflictDoNothing()
            .returning({ id: crmFollowupReminders.id });
          if (!inserted[0]) continue;
          await this.notifications.publish({
            tenantId: plugin.tenantId,
            userIds: [ownerUserId],
            category: 'todo',
            title: `客户跟进提醒：${row.title ?? '跟进记录'}`,
            body: `计划跟进时间 ${remindAtIso}`,
            target: { targetType: 'record', id: row.id },
            now,
          });
          sent += 1;
        } catch (error) {
          this.logger.warn(
            `CRM 跟进提醒发送失败 followup=${row.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    return sent;
  }

  // ---------------------------------------------------------------- contract payment reconciliation

  private async reconcileInTx(
    contractId: string,
    auth?: AuthContext,
    markEffective = false,
  ): Promise<Record<string, unknown>> {
    const rows = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.id, contractId),
          eq(records.objectCode, 'crm_contract'),
          isNull(records.deletedAt),
        ),
      )
      .limit(1);
    const contract = rows[0];
    if (!contract) {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '合同不存在', 404);
    }
    const data = asData(contract.data);
    const payments = await this.db
      .select({ data: records.data })
      .from(records)
      .where(
        and(
          eq(records.tenantId, contract.tenantId),
          eq(records.objectCode, 'crm_payment'),
          isNull(records.deletedAt),
          sql`${records.data}->>'contract_id' = ${contractId}`,
          sql`coalesce(${records.data}->>'status', 'confirmed') = 'confirmed'`,
        ),
      );
    let paid = new Decimal(0);
    for (const payment of payments) {
      const amount = new Decimal(String(asData(payment.data).amount ?? 0));
      if (amount.isFinite() && amount.gt(0)) paid = paid.plus(amount);
    }
    const contractAmount = new Decimal(String(asNumber(data.contract_amount, 0)));
    const paidRounded = paid.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const unpaid = Decimal.max(0, contractAmount.minus(paidRounded)).toDecimalPlaces(
      2,
      Decimal.ROUND_HALF_UP,
    );
    const paymentStatus =
      contractAmount.gt(0) && unpaid.lte(0)
        ? 'paid'
        : paidRounded.gt(0)
          ? 'partial'
          : 'unpaid';
    const nextData: Record<string, unknown> = {
      ...data,
      paid_amount: roundMoney(paidRounded),
      unpaid_amount: roundMoney(unpaid),
      payment_status: paymentStatus,
    };
    if (markEffective) nextData.contract_status = 'effective';
    const now = new Date();
    await this.db
      .update(records)
      .set({
        data: nextData,
        version: contract.version + 1,
        updatedAt: now,
        ...(auth ? { updatedBy: auth.currentUser.id } : {}),
      })
      .where(and(eq(records.tenantId, contract.tenantId), eq(records.id, contract.id)));
    return {
      contractId,
      contractAmount: roundMoney(contractAmount),
      paidAmount: roundMoney(paidRounded),
      unpaidAmount: roundMoney(unpaid),
      paymentStatus,
      contractStatus: nextData.contract_status ?? data.contract_status ?? null,
      paymentCount: payments.length,
    };
  }

  async reconcileContract(auth: AuthContext, contractId: string) {
    return this.reconcileInTx(contractId, auth, false);
  }

  async onContractApproved(auth: AuthContext, contractId: string) {
    return this.reconcileInTx(contractId, auth, true);
  }

  // ---------------------------------------------------------------- lead conversion

  async convertLead(auth: AuthContext, leadId: string, input: CrmLeadConvertInput) {
    assertPermission(auth.currentUser, 'obj:crm_lead:read');
    assertPermission(auth.currentUser, 'obj:crm_lead:update');
    assertPermission(auth.currentUser, 'obj:crm_customer:create');
    await this.getSettings(auth.tenant.id);

    const existing = await this.db
      .select()
      .from(crmLeadConversions)
      .where(
        and(
          eq(crmLeadConversions.tenantId, auth.tenant.id),
          eq(crmLeadConversions.leadId, leadId),
        ),
      )
      .limit(1);
    if (existing[0]) {
      return {
        leadId,
        customerId: existing[0].customerId,
        contactId: existing[0].contactId,
        opportunityId: existing[0].opportunityId,
        duplicate: true,
      };
    }

    const lead = await this.records.getDetail(auth, 'crm_lead', leadId);
    const data = asData(lead.data);
    if (data.status === 'converted') {
      throw new AppException(ERROR_CODES.CRM_LEAD_ALREADY_CONVERTED, '线索已转化', 409);
    }
    const nowIso = new Date().toISOString();
    const customerName =
      input.customerName?.trim() ||
      String(data.company_name ?? '').trim() ||
      String(data.name ?? '').trim() ||
      lead.title ||
      '未命名客户';
    const phone = input.phone?.trim() || (typeof data.phone === 'string' ? data.phone : undefined);
    const taxNo = input.taxNo?.trim() || (typeof data.tax_no === 'string' ? data.tax_no : undefined);

    const customer = await this.records.create(auth, 'crm_customer', {
      submit: false,
      data: {
        name: customerName,
        phone: phone ?? null,
        tax_no: taxNo ?? null,
        source: typeof data.source === 'string' && data.source ? data.source : 'other',
        pool_status: 'private',
        owner: auth.currentUser.id,
        claimed_at: nowIso,
        last_follow_at: nowIso,
        remark: typeof data.remark === 'string' ? data.remark : null,
      },
    });

    const contactName = input.contactName?.trim() || String(data.contact_name ?? '').trim();
    let contactId: string | null = null;
    if (contactName) {
      const contact = await this.records.create(auth, 'crm_contact', {
        submit: false,
        data: {
          name: contactName,
          phone: phone ?? null,
          title: typeof data.contact_title === 'string' ? data.contact_title : null,
          customer_id: customer.id,
          is_primary: true,
        },
      });
      contactId = contact.id;
    }

    let opportunityId: string | null = null;
    if (input.createOpportunity !== false) {
      const opportunityAmount = input.opportunityAmount ?? 0;
      const opportunity = await this.records.create(auth, 'crm_opportunity', {
        submit: false,
        data: {
          opportunity_name:
            input.opportunityName?.trim() || `${customerName} · 初始商机`,
          customer_id: customer.id,
          stage: 'initial',
          amount: asNumber(opportunityAmount, 0),
          win_probability: 20,
          owner: auth.currentUser.id,
        },
      });
      opportunityId = opportunity.id;
    }

    await this.records.update(auth, 'crm_lead', leadId, {
      version: lead.version,
      data: {
        status: 'converted',
        converted_customer_id: customer.id,
        converted_at: nowIso,
      },
    });

    try {
      await this.db.insert(crmLeadConversions).values({
        tenantId: auth.tenant.id,
        leadId,
        customerId: customer.id,
        contactId,
        opportunityId,
        convertedBy: auth.currentUser.id,
      });
    } catch (error) {
      const raced = await this.db
        .select()
        .from(crmLeadConversions)
        .where(
          and(
            eq(crmLeadConversions.tenantId, auth.tenant.id),
            eq(crmLeadConversions.leadId, leadId),
          ),
        )
        .limit(1);
      if (raced[0]) {
        throw new AppException(ERROR_CODES.CRM_LEAD_ALREADY_CONVERTED, '线索已转化', 409);
      }
      throw error;
    }

    await this.db.insert(crmPoolLogs).values({
      tenantId: auth.tenant.id,
      recordId: leadId,
      action: 'convert',
      fromUserId: null,
      toUserId: auth.currentUser.id,
      actorId: auth.currentUser.id,
      reason: '线索转化为客户',
      detailJson: { customerId: customer.id, contactId, opportunityId },
    });
    await this.auditRecord(auth, 'crm.lead.convert', leadId, {
      customerId: customer.id,
      contactId,
      opportunityId,
    });
    return {
      leadId,
      customerId: customer.id,
      contactId,
      opportunityId,
      customer: { id: customer.id, title: customer.title, data: customer.data },
      duplicate: false,
    };
  }

  // ---------------------------------------------------------------- performance dashboard

  async performance(auth: AuthContext) {
    assertPermission(auth.currentUser, 'obj:crm_contract:read');
    await this.getSettings(auth.tenant.id);
    const contractPlan = await this.iam.getDataScopePlan(
      auth.tenant.id,
      auth.currentUser.id,
      'crm_contract',
    );
    const opportunityPlan = await this.iam.getDataScopePlan(
      auth.tenant.id,
      auth.currentUser.id,
      'crm_opportunity',
    );

    const contractRows = await this.db
      .select({
        ownerOrgId: records.ownerOrgId,
        ownerUserId: records.ownerUserId,
        contractCount: sql<number>`count(*)::int`,
        contractAmount: sql<number>`coalesce(sum((${records.data}->>'contract_amount')::float8), 0)::float8`,
        paidAmount: sql<number>`coalesce(sum((${records.data}->>'paid_amount')::float8), 0)::float8`,
        unpaidAmount: sql<number>`coalesce(sum((${records.data}->>'unpaid_amount')::float8), 0)::float8`,
      })
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          eq(records.objectCode, 'crm_contract'),
          eq(records.flowStatus, 'approved'),
          isNull(records.deletedAt),
          contractPlan.condition,
        ),
      )
      .groupBy(records.ownerOrgId, records.ownerUserId);

    const orgIds = [
      ...new Set(
        contractRows
          .map((row) => row.ownerOrgId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const userIds = [...new Set(contractRows.map((row) => row.ownerUserId))];
    const orgNames = new Map<string, string>();
    if (orgIds.length > 0) {
      const orgRows = await this.db
        .select({ id: orgUnits.id, name: orgUnits.name })
        .from(orgUnits)
        .where(and(eq(orgUnits.tenantId, auth.tenant.id), inArray(orgUnits.id, orgIds)));
      for (const row of orgRows) orgNames.set(row.id, row.name);
    }
    const userNames = new Map<string, string>();
    if (userIds.length > 0) {
      const userRows = await this.db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.tenantId, auth.tenant.id), inArray(users.id, userIds)));
      for (const row of userRows) userNames.set(row.id, row.name);
    }

    const userRanking = contractRows
      .map((row) => ({
        userId: row.ownerUserId,
        userName: userNames.get(row.ownerUserId) ?? row.ownerUserId,
        orgId: row.ownerOrgId,
        orgName: row.ownerOrgId ? (orgNames.get(row.ownerOrgId) ?? null) : null,
        contractCount: Number(row.contractCount),
        contractAmount: roundMoney(new Decimal(asNumber(row.contractAmount))),
        paidAmount: roundMoney(new Decimal(asNumber(row.paidAmount))),
        unpaidAmount: roundMoney(new Decimal(asNumber(row.unpaidAmount))),
        collectionRate:
          asNumber(row.contractAmount) > 0
            ? Math.round((asNumber(row.paidAmount) / asNumber(row.contractAmount)) * 1000) / 10
            : 0,
      }))
      .sort((a, b) => b.contractAmount - a.contractAmount || b.paidAmount - a.paidAmount);

    const deptMap = new Map<
      string | null,
      { contractCount: number; contractAmount: decimalLike; paidAmount: decimalLike; unpaidAmount: decimalLike }
    >();
    for (const row of contractRows) {
      const key = row.ownerOrgId ?? null;
      const existing = deptMap.get(key) ?? {
        contractCount: 0,
        contractAmount: new Decimal(0),
        paidAmount: new Decimal(0),
        unpaidAmount: new Decimal(0),
      };
      existing.contractCount += Number(row.contractCount);
      existing.contractAmount = existing.contractAmount.plus(asNumber(row.contractAmount));
      existing.paidAmount = existing.paidAmount.plus(asNumber(row.paidAmount));
      existing.unpaidAmount = existing.unpaidAmount.plus(asNumber(row.unpaidAmount));
      deptMap.set(key, existing);
    }
    const deptRanking = [...deptMap.entries()]
      .map(([orgId, value]) => ({
        orgId,
        orgName: orgId ? (orgNames.get(orgId) ?? orgId) : '未分配部门',
        contractCount: value.contractCount,
        contractAmount: roundMoney(value.contractAmount),
        paidAmount: roundMoney(value.paidAmount),
        unpaidAmount: roundMoney(value.unpaidAmount),
        collectionRate:
          value.contractAmount.gt(0)
            ? value.paidAmount
                .div(value.contractAmount)
                .times(1000)
                .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
                .toNumber() / 10
            : 0,
      }))
      .sort((a, b) => b.contractAmount - a.contractAmount || b.paidAmount - a.paidAmount);

    const funnelRows = await this.db
      .select({
        stage: sql<string>`coalesce(${records.data}->>'stage', 'initial')`,
        opportunityCount: sql<number>`count(*)::int`,
        amount: sql<number>`coalesce(sum((${records.data}->>'amount')::float8), 0)::float8`,
      })
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          eq(records.objectCode, 'crm_opportunity'),
          isNull(records.deletedAt),
          opportunityPlan.condition,
        ),
      )
      .groupBy(sql`coalesce(${records.data}->>'stage', 'initial')`);
    const funnelById = new Map(funnelRows.map((row) => [row.stage, row]));
    const funnel = OPPORTUNITY_STAGES.map((stage) => {
      const row = funnelById.get(stage.value);
      return {
        stage: stage.value,
        label: stage.label,
        count: Number(row?.opportunityCount ?? 0),
        amount: roundMoney(new Decimal(asNumber(row?.amount ?? 0))),
      };
    });

    const totalContractAmount = contractRows.reduce(
      (sum, row) => sum.plus(asNumber(row.contractAmount)),
      new Decimal(0),
    );
    const totalPaidAmount = contractRows.reduce(
      (sum, row) => sum.plus(asNumber(row.paidAmount)),
      new Decimal(0),
    );
    const totalUnpaidAmount = contractRows.reduce(
      (sum, row) => sum.plus(asNumber(row.unpaidAmount)),
      new Decimal(0),
    );
    return {
      summary: {
        contractCount: contractRows.reduce((sum, row) => sum + Number(row.contractCount), 0),
        contractAmount: roundMoney(totalContractAmount),
        paidAmount: roundMoney(totalPaidAmount),
        unpaidAmount: roundMoney(totalUnpaidAmount),
      },
      funnel,
      deptRanking,
      userRanking,
      scope: {
        unrestricted: contractPlan.unrestricted,
        orgIds: contractPlan.access.orgIds,
      },
    };
  }

  // ---------------------------------------------------------------- automation action dispatcher

  private actionString(input: Record<string, unknown>, key: string): string {
    const value = input[key];
    if (typeof value !== 'string' || !value.trim()) {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, `CRM 插件动作缺少参数：${key}`, 400);
    }
    return value.trim();
  }

  async executeAction(
    auth: AuthContext,
    actionCode: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    await this.getSettings(auth.tenant.id);
    if (actionCode === 'crm.contract.reconcile') {
      return this.reconcileContract(auth, this.actionString(input, 'contractId'));
    }
    if (actionCode === 'crm.contract.on_approved') {
      return this.onContractApproved(auth, this.actionString(input, 'contractId'));
    }
    if (actionCode === 'crm.followup.touch') {
      return this.touchCustomerFromFollowup({
        customerId: typeof input.customerId === 'string' ? input.customerId : undefined,
        followUpAt: typeof input.followUpAt === 'string' ? input.followUpAt : undefined,
      });
    }
    if (actionCode === 'crm.check_duplicate') {
      const parsed = {
        phone: typeof input.phone === 'string' && input.phone.trim() ? input.phone.trim() : undefined,
        name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : undefined,
        taxNo:
          typeof input.taxNo === 'string' && input.taxNo.trim() ? input.taxNo.trim() : undefined,
        excludeId:
          typeof input.excludeId === 'string' && input.excludeId.trim()
            ? input.excludeId.trim()
            : undefined,
      };
      if (!parsed.phone && !parsed.name && !parsed.taxNo) {
        throw new AppException(
          ERROR_CODES.AUTO_ACTION_FAILED,
          'CRM 查重至少需要手机号、名称或税号之一',
          400,
        );
      }
      return (await this.checkDuplicates(auth, parsed)) as unknown as Record<string, unknown>;
    }
    if (actionCode === 'crm.claim') {
      const customerId = this.actionString(input, 'customerId');
      return (await this.claim(auth, customerId)) as unknown as Record<string, unknown>;
    }
    if (actionCode === 'crm.performance.rank') {
      return (await this.performance(auth)) as unknown as Record<string, unknown>;
    }
    if (actionCode === 'crm.lead.convert') {
      const leadId = this.actionString(input, 'leadId');
      return (await this.convertLead(auth, leadId, {})) as unknown as Record<string, unknown>;
    }
    throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, `插件动作不存在：${actionCode}`, 400);
  }

  // ---------------------------------------------------------------- audit helper

  private async auditRecord(
    auth: AuthContext,
    action: string,
    targetId: string,
    detail: Record<string, unknown>,
  ) {
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      channel: auth.via,
      action,
      targetType: 'crm_record',
      targetId,
      detail,
      result: 'ok',
      ip: auth.session.ip,
    });
  }
}

type decimalLike = Decimal;