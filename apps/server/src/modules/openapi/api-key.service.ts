import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES, type CurrentUser } from '@atlas/shared-types';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { openApiKeys, users } from '../../common/db/schema/auth';
import { tenants } from '../../common/db/schema/system';
import { roles, roleAssignments } from '../../common/db/schema/iam';
import { AesGcmService } from '../../common/security/aes-gcm.service';
import { PermissionCacheService } from '../../common/security/permission-cache.service';
import { AuditService } from '../audit/audit.service';
import { AuthRepository } from '../auth/auth.repository';
import type { AuthContext } from '../auth/auth.types';

export const OPEN_API_SCOPES = [
  'records:read',
  'records:write',
  'changesets:propose',
  'org:sync',
] as const;

export interface ApiKeyInput {
  name: string;
  serviceUsername?: string;
  serviceName?: string;
  roleCodes?: string[];
  allowedScopes: string[];
  ipWhitelist?: string[];
  rateLimitRpm?: number;
  expiresAt?: string;
}

export interface ApiKeyRecord {
  id: string;
  keyId: string;
  name: string;
  serviceUserId: string;
  serviceUsername: string;
  allowedScopes: string[];
  ipWhitelist: string[];
  rateLimitRpm: number;
  status: string;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

@Injectable()
export class ApiKeyService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AesGcmService) private readonly aes: AesGcmService,
    @Inject(AuthRepository) private readonly authRepository: AuthRepository,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PermissionCacheService) private readonly cache: PermissionCacheService,
  ) {}

  async list(auth: AuthContext): Promise<ApiKeyRecord[]> {
    this.assertSuperAdmin(auth);
    const rows = await this.db
      .select({
        key: openApiKeys,
        serviceUsername: users.username,
      })
      .from(openApiKeys)
      .innerJoin(users, eq(openApiKeys.serviceUserId, users.id))
      .where(eq(openApiKeys.tenantId, auth.tenant.id))
      .orderBy(desc(openApiKeys.createdAt));
    return rows.map((row) => ({
      id: row.key.id,
      keyId: row.key.keyId,
      name: row.key.name,
      serviceUserId: row.key.serviceUserId,
      serviceUsername: row.serviceUsername,
      allowedScopes: row.key.allowedScopes,
      ipWhitelist: row.key.ipWhitelist,
      rateLimitRpm: row.key.rateLimitRpm,
      status: row.key.status,
      lastUsedAt: row.key.lastUsedAt,
      expiresAt: row.key.expiresAt,
      createdAt: row.key.createdAt,
    }));
  }

  async create(auth: AuthContext, input: ApiKeyInput) {
    this.assertSuperAdmin(auth);
    const invalidScopes = input.allowedScopes.filter(
      (scope) => !OPEN_API_SCOPES.includes(scope as (typeof OPEN_API_SCOPES)[number]),
    );
    if (invalidScopes.length > 0) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        `不支持的开放接口范围：${invalidScopes.join(', ')}`,
        400,
      );
    }
    const serviceUsername = input.serviceUsername ?? `svc_${randomBytes(6).toString('hex')}`;
    const existing = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.tenantId, auth.tenant.id), eq(users.username, serviceUsername)))
      .limit(1);
    if (existing.length > 0) {
      throw new AppException(ERROR_CODES.CONFLICT, '服务账号用户名已存在', 409);
    }

    const roleRows =
      input.roleCodes && input.roleCodes.length > 0
        ? await this.db
            .select({ id: roles.id, code: roles.code })
            .from(roles)
            .where(
              and(
                eq(roles.tenantId, auth.tenant.id),
                inArray(roles.code, input.roleCodes),
                eq(roles.status, 'active'),
              ),
            )
        : [];
    if (roleRows.length !== (input.roleCodes?.length ?? 0)) {
      const found = new Set(roleRows.map((row) => row.code));
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        `服务账号角色不存在：${(input.roleCodes ?? []).filter((code) => !found.has(code)).join(', ')}`,
        400,
      );
    }

    const result = await this.db.transaction(async (tx) => {
      const userRows = await tx
        .insert(users)
        .values({
          tenantId: auth.tenant.id,
          username: serviceUsername,
          name: input.serviceName ?? input.name,
          passwordHash: '!service-account-no-login',
          mustChangePassword: false,
          isServiceAccount: true,
          isSuperAdmin: roleRows.some((role) => role.code === 'super_admin'),
          status: 'active',
        })
        .returning();
      const serviceUser = userRows[0];
      if (!serviceUser) throw new Error('创建服务账号失败');
      if (roleRows.length > 0) {
        await tx.insert(roleAssignments).values(
          roleRows.map((role) => ({
            tenantId: auth.tenant.id,
            roleId: role.id,
            subjectType: 'user',
            subjectId: serviceUser.id,
          })),
        );
      }
      const keyId = `ak_live_${randomBytes(10).toString('hex')}`;
      const secret = randomBytes(32).toString('base64url');
      const keyRows = await tx
        .insert(openApiKeys)
        .values({
          tenantId: auth.tenant.id,
          keyId,
          name: input.name,
          secretEnc: this.aes.encrypt(secret),
          serviceUserId: serviceUser.id,
          allowedScopes: input.allowedScopes,
          ipWhitelist: input.ipWhitelist ?? [],
          rateLimitRpm: input.rateLimitRpm ?? 300,
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          createdBy: auth.currentUser.id,
        })
        .returning();
      const key = keyRows[0];
      if (!key) throw new Error('创建 API Key 失败');
      return { key, secret, serviceUser };
    });

    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      action: 'system.api_key.create',
      targetType: 'open_api_key',
      targetId: result.key.id,
      result: 'ok',
      detail: {
        keyId: result.key.keyId,
        serviceUserId: result.serviceUser.id,
        allowedScopes: input.allowedScopes,
      },
    });
    return {
      id: result.key.id,
      keyId: result.key.keyId,
      name: result.key.name,
      secret: result.secret,
      serviceUserId: result.serviceUser.id,
      serviceUsername: result.serviceUser.username,
      allowedScopes: result.key.allowedScopes,
      expiresAt: result.key.expiresAt,
      createdAt: result.key.createdAt,
    };
  }

  async revoke(auth: AuthContext, id: string) {
    this.assertSuperAdmin(auth);
    const rows = await this.db
      .select()
      .from(openApiKeys)
      .where(and(eq(openApiKeys.tenantId, auth.tenant.id), eq(openApiKeys.id, id)))
      .limit(1);
    const key = rows[0];
    if (!key) throw new AppException(ERROR_CODES.NOT_FOUND, 'API Key 不存在', 404);
    await this.db.transaction(async (tx) => {
      await tx
        .update(openApiKeys)
        .set({ status: 'revoked' })
        .where(and(eq(openApiKeys.tenantId, auth.tenant.id), eq(openApiKeys.id, id)));
      await tx
        .update(users)
        .set({ status: 'disabled', updatedAt: new Date() })
        .where(eq(users.id, key.serviceUserId));
    });
    await this.cache.deleteByPrefix(`perm:${auth.tenant.id}:`);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      action: 'system.api_key.revoke',
      targetType: 'open_api_key',
      targetId: id,
      result: 'ok',
      detail: { keyId: key.keyId, serviceUserId: key.serviceUserId },
    });
    return { revoked: true };
  }

  async authenticate(input: {
    keyId: string;
    signature: string;
    timestamp: string;
    nonce: string;
    method: string;
    path: string;
    ip?: string;
  }): Promise<{
    currentUser: CurrentUser;
    apiKeyId: string;
    keyId: string;
    tenantId: string;
    tenant: typeof tenants.$inferSelect;
    user: typeof users.$inferSelect;
  }> {
    const rows = await this.db
      .select()
      .from(openApiKeys)
      .where(eq(openApiKeys.keyId, input.keyId))
      .limit(1);
    const key = rows[0];
    if (!key || key.status !== 'active') {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, 'API Key 无效', 401);
    }
    if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, 'API Key 已过期', 401);
    }
    if (key.ipWhitelist.length > 0 && input.ip && !key.ipWhitelist.includes(input.ip)) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, 'IP 不在 API Key 白名单内', 403);
    }
    const timestamp = Number(input.timestamp);
    if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, '签名时间戳超出 ±300 秒窗口', 401);
    }
    const nonceKey = `openapi:nonce:${key.keyId}:${input.nonce}`;
    const used = await this.cache.get<string>(nonceKey);
    if (used) throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, 'Nonce 已使用，疑似重放', 401);
    await this.cache.set(nonceKey, '1', 600);

    const secret = this.aes.decrypt(key.secretEnc);
    const expected = createHmac('sha256', secret)
      .update(
        `${input.timestamp}\n${input.nonce}\n${input.method.toUpperCase()}\n${input.path}`,
        'utf8',
      )
      .digest('hex');
    const received = input.signature.toLowerCase();
    if (
      expected.length !== received.length ||
      !timingSafeEqual(Buffer.from(expected), Buffer.from(received))
    ) {
      throw new AppException(ERROR_CODES.CHAN_SIGNATURE_INVALID, '开放接口签名校验失败', 401);
    }

    const context = await this.authRepository.getUserContext(key.tenantId, key.serviceUserId);
    if (!context || context.user.status !== 'active' || !context.user.isServiceAccount) {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, '服务账号不可用', 401);
    }
    await this.db
      .update(openApiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(openApiKeys.id, key.id));
    return {
      currentUser: {
        id: context.user.id,
        username: context.user.username,
        name: context.user.name,
        employeeNo: context.user.employeeNo ?? undefined,
        isConfigAdmin: context.isConfigAdmin,
        permissions: context.permissions,
        dataScope: context.dataScope,
        configVersion: context.tenant.configVersion,
        mustChangePassword: false,
      },
      apiKeyId: key.id,
      keyId: key.keyId,
      tenantId: key.tenantId,
      tenant: context.tenant,
      user: context.user,
    };
  }

  async findByApiKeyId(tenantId: string, id: string) {
    const rows = await this.db
      .select()
      .from(openApiKeys)
      .where(and(eq(openApiKeys.tenantId, tenantId), eq(openApiKeys.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  private assertSuperAdmin(auth: AuthContext) {
    if (!auth.user.isSuperAdmin) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅超级管理员可管理开放接口 API Key', 403);
    }
  }
}
