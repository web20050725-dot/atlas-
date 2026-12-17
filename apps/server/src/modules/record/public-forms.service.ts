import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { verify as argonVerify } from 'argon2';
import { and, asc, eq, or, sql } from 'drizzle-orm';
import QRCode from 'qrcode';
import { formSchemaSchema } from '@atlas/form-core';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission } from '../../common/auth/permissions';
import { env } from '../../common/config/env';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { withTenantTransaction } from '../../common/db/tenant-context';
import { objectDefs, publicForms } from '../../common/db/schema/meta';
import { tenants } from '../../common/db/schema/system';
import { userSessions, users } from '../../common/db/schema/auth';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { RecordService } from './record.service';

type JsonObject = Record<string, unknown>;
type PublicFormRow = typeof publicForms.$inferSelect;

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : null;
}

@Injectable()
export class PublicFormsService {
  private readonly rateBuckets = new Map<string, number[]>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(RecordService) private readonly records: RecordService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private consumeRateLimit(shareKey: string, ip: string | null, limit: number): void {
    const key = `${shareKey}:${ip ?? 'unknown'}`;
    const now = Date.now();
    const windowStart = now - 60_000;
    const recent = (this.rateBuckets.get(key) ?? []).filter((ts) => ts > windowStart);
    if (recent.length >= limit) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((60_000 - (now - (recent[0] ?? now))) / 1000),
      );
      this.rateBuckets.set(key, recent);
      throw new AppException(
        ERROR_CODES.AUTH_RATE_LIMITED,
        `提交过于频繁，请 ${retryAfterSec} 秒后再试`,
        429,
        { retryAfterSec },
      );
    }
    recent.push(now);
    this.rateBuckets.set(key, recent);
    if (this.rateBuckets.size > 5000) {
      for (const [bucketKey, timestamps] of this.rateBuckets) {
        if (timestamps.every((ts) => ts <= windowStart)) this.rateBuckets.delete(bucketKey);
      }
    }
  }

  private async findFormByShareKey(shareKey: string): Promise<PublicFormRow | null> {
    const rows = await this.db
      .select()
      .from(publicForms)
      .where(eq(publicForms.shareKey, shareKey))
      .limit(1);
    return rows[0] ?? null;
  }

  private assertFormOpen(form: PublicFormRow, now = new Date()): void {
    if (!form.enabled) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '公开表单已停用', 410);
    }
    if (form.expiresAt && now.getTime() > form.expiresAt.getTime()) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '公开表单已过期', 410);
    }
    if (form.maxSubmissions !== null && form.submittedCount >= form.maxSubmissions) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '公开表单提交次数已达上限', 410);
    }
  }

  private async loadSafeFields(form: PublicFormRow) {
    const [object] = await this.db
      .select({ schemaJson: objectDefs.schemaJson })
      .from(objectDefs)
      .where(and(eq(objectDefs.tenantId, form.tenantId), eq(objectDefs.code, form.objectCode)))
      .limit(1);
    if (!object) return [];
    const parsed = formSchemaSchema.safeParse(object.schemaJson);
    if (!parsed.success) return [];
    const whitelist = new Set(form.fieldsJson ?? []);
    const fields = [];
    for (const field of parsed.data.fields) {
      if (!whitelist.has(field.code)) continue;
      const config = (field.config ?? {}) as JsonObject;
      const rawOptions = Array.isArray(config.options) ? config.options : [];
      const options = rawOptions
        .map((item) => asObject(item))
        .filter((item): item is JsonObject => Boolean(item && typeof item.value === 'string'))
        .map((item) => ({
          value: String(item.value),
          label: typeof item.label === 'string' ? item.label : String(item.value),
        }));
      fields.push({
        code: field.code,
        name: field.name,
        type: field.type,
        required: field.required === true,
        ...(field.placeholder ? { placeholder: field.placeholder } : {}),
        ...(field.helpText ? { description: field.helpText } : {}),
        ...(options.length > 0 ? { options } : {}),
      });
    }
    return fields;
  }

  /** 免登公开读取：只返回白名单字段的前端描述，不暴露对象内部配置与提交数据。 */
  async getPublicConfig(shareKey: string) {
    const form = await this.findFormByShareKey(shareKey);
    if (!form) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '公开表单不存在', 404);
    }
    this.assertFormOpen(form);
    const config = (form.configJson ?? {}) as JsonObject;
    const fields = await this.loadSafeFields(form);
    return {
      name: form.name,
      description: typeof config.description === 'string' ? config.description : '',
      fields,
      passwordRequired: Boolean(form.passwordHash),
      remaining:
        form.maxSubmissions === null
          ? null
          : Math.max(0, form.maxSubmissions - form.submittedCount),
      expiresAt: form.expiresAt ? form.expiresAt.toISOString() : null,
      submitMessage:
        typeof config.submitMessage === 'string' && config.submitMessage
          ? config.submitMessage
          : '提交成功，感谢您的填写',
    };
  }

  private async buildSyntheticAuth(form: PublicFormRow): Promise<AuthContext> {
    const [tenant] = await this.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, form.tenantId))
      .limit(1);
    const [user] = await this.db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, form.tenantId), eq(users.id, form.createdBy)))
      .limit(1);
    if (!tenant || !user) {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '公开表单缺少租户或创建人', 500);
    }
    const now = new Date();
    const session = {
      id: randomUUID(),
      tenantId: form.tenantId,
      userId: user.id,
      tokenHash: `public-form:${randomUUID()}`,
      clientType: 'public_form',
      deviceInfo: 'public-form',
      ip: null,
      expiresAt: new Date(now.getTime() + 60_000),
      lastActiveAt: now,
      revokedAt: null,
      createdAt: now,
    } as typeof userSessions.$inferSelect;
    return {
      user,
      tenant,
      session,
      currentUser: {
        id: user.id,
        username: user.username,
        name: user.name,
        employeeNo: user.employeeNo ?? undefined,
        isConfigAdmin: true,
        permissions: ['*'],
        dataScope: 'all',
        configVersion: tenant.configVersion,
        mustChangePassword: false,
      },
      via: 'bearer',
    };
  }

  /** 免登提交：白名单校验、密码校验、频控、并发上限保护与失败补偿。 */
  async submit(shareKey: string, payload: unknown, ip: string | null) {
    const form = await this.findFormByShareKey(shareKey);
    if (!form) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '公开表单不存在', 404);
    }
    const config = (form.configJson ?? {}) as JsonObject;
    const rateLimitPerMinute =
      typeof config.rateLimitPerMinute === 'number' && config.rateLimitPerMinute > 0
        ? Math.floor(config.rateLimitPerMinute)
        : 10;
    this.consumeRateLimit(shareKey, ip, rateLimitPerMinute);

    const body = asObject(payload);
    if (!body) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '请求体格式不合法', 400);
    }
    const password = typeof body.password === 'string' ? body.password : undefined;
    let data: JsonObject;
    if (Object.prototype.hasOwnProperty.call(body, 'data')) {
      for (const key of Object.keys(body)) {
        if (key !== 'password' && key !== 'data') {
          throw new AppException(
            ERROR_CODES.VALIDATION_FAILED,
            `包含不在白名单内的字段：${key}`,
            400,
          );
        }
      }
      const inner = asObject(body.data);
      if (!inner) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, 'data 必须是对象', 400);
      }
      data = inner;
    } else {
      const { password: _ignored, ...rest } = body;
      data = rest;
    }

    const whitelist = new Set(form.fieldsJson ?? []);
    for (const key of Object.keys(data)) {
      if (!whitelist.has(key)) {
        throw new AppException(
          ERROR_CODES.VALIDATION_FAILED,
          `包含不在白名单内的字段：${key}`,
          400,
        );
      }
    }

    if (form.passwordHash) {
      if (!password) {
        throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '请输入访问口令', 403);
      }
      let valid = false;
      try {
        valid = await argonVerify(form.passwordHash, password);
      } catch {
        valid = false;
      }
      if (!valid) {
        await this.audit.tryRecord({
          tenantId: form.tenantId,
          action: 'public_form.submit',
          targetType: 'public_form',
          targetId: form.code,
          result: 'denied',
          detail: { reason: 'bad_password' },
          ip,
        });
        throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '访问口令错误', 403);
      }
    }

    const submitFlow = config.submitFlow === true;
    const reserved = await withTenantTransaction(
      { tenantId: form.tenantId, userId: form.createdBy },
      async (tx) => {
        const now = new Date();
        const rows = await tx
          .update(publicForms)
          .set({ submittedCount: sql`${publicForms.submittedCount} + 1`, updatedAt: now })
          .where(
            and(
              eq(publicForms.id, form.id),
              eq(publicForms.tenantId, form.tenantId),
              eq(publicForms.enabled, true),
              or(
                sql`${publicForms.maxSubmissions} IS NULL`,
                sql`${publicForms.submittedCount} < ${publicForms.maxSubmissions}`,
              ),
              or(
                sql`${publicForms.expiresAt} IS NULL`,
                sql`${publicForms.expiresAt} > ${now}`,
              ),
            ),
          )
          .returning({ id: publicForms.id, submittedCount: publicForms.submittedCount });
        return rows[0] ?? null;
      },
      this.db,
    );
    if (!reserved) {
      const fresh = await this.findFormByShareKey(shareKey);
      if (fresh) this.assertFormOpen(fresh);
      throw new AppException(ERROR_CODES.NOT_FOUND, '公开表单已过期或提交次数已达上限', 410);
    }

    let recordId: string;
    try {
      const auth = await this.buildSyntheticAuth(form);
      const created = await this.records.create(auth, form.objectCode, {
        data,
        submit: submitFlow,
      });
      recordId = created.id;
    } catch (error) {
      await this.db
        .update(publicForms)
        .set({ submittedCount: sql`GREATEST(${publicForms.submittedCount} - 1, 0)` })
        .where(and(eq(publicForms.id, form.id), eq(publicForms.tenantId, form.tenantId)));
      await this.audit.tryRecord({
        tenantId: form.tenantId,
        action: 'public_form.submit',
        targetType: 'public_form',
        targetId: form.code,
        result: 'failed',
        detail: {
          reason: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
        },
        ip,
      });
      throw error;
    }

    await this.audit.tryRecord({
      tenantId: form.tenantId,
      action: 'public_form.submit',
      targetType: 'public_form',
      targetId: form.code,
      result: 'ok',
      detail: { recordId },
      ip,
    });
    const submitMessage =
      typeof config.submitMessage === 'string' && config.submitMessage
        ? config.submitMessage
        : '提交成功，感谢您的填写';
    return { recordId, message: submitMessage };
  }

  private shareUrlFor(shareKey: string): string {
    const base = env.ATLAS_PUBLIC_BASE_URL.replace(/\/+$/, '');
    return `${base}/public-form/${shareKey}`;
  }

  private async toAdminView(form: PublicFormRow, withQr: boolean) {
    const config = (form.configJson ?? {}) as JsonObject;
    const shareUrl = this.shareUrlFor(form.shareKey);
    return {
      id: form.id,
      code: form.code,
      name: form.name,
      objectCode: form.objectCode,
      enabled: form.enabled,
      description: typeof config.description === 'string' ? config.description : '',
      fields: form.fieldsJson,
      expiresAt: form.expiresAt ? form.expiresAt.toISOString() : null,
      maxSubmissions: form.maxSubmissions,
      submittedCount: form.submittedCount,
      remaining:
        form.maxSubmissions === null
          ? null
          : Math.max(0, form.maxSubmissions - form.submittedCount),
      passwordRequired: Boolean(form.passwordHash),
      submitMessage: typeof config.submitMessage === 'string' ? config.submitMessage : '',
      submitFlow: config.submitFlow === true,
      rateLimitPerMinute:
        typeof config.rateLimitPerMinute === 'number' ? config.rateLimitPerMinute : 10,
      shareKey: form.shareKey,
      shareUrl,
      ...(withQr
        ? {
            qrCodeDataUrl: await QRCode.toDataURL(shareUrl, {
              margin: 1,
              width: 240,
              errorCorrectionLevel: 'M',
            }),
          }
        : {}),
      createdAt: form.createdAt,
      updatedAt: form.updatedAt,
    };
  }

  /** 管理端列表：需要配置读取权限，仅返回链接与配置摘要，不泄露密码哈希。 */
  async listAdmin(auth: AuthContext) {
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    const rows = await this.db
      .select()
      .from(publicForms)
      .where(eq(publicForms.tenantId, auth.tenant.id))
      .orderBy(asc(publicForms.code));
    const items = [];
    for (const row of rows) items.push(await this.toAdminView(row, false));
    return { items };
  }

  async getAdmin(auth: AuthContext, code: string) {
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    const rows = await this.db
      .select()
      .from(publicForms)
      .where(and(eq(publicForms.tenantId, auth.tenant.id), eq(publicForms.code, code)))
      .limit(1);
    const form = rows[0];
    if (!form) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '公开表单不存在', 404);
    }
    return this.toAdminView(form, true);
  }
}