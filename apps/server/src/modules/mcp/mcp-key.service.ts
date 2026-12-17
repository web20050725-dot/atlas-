import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { AppException, ERROR_CODES, type CurrentUser } from '@atlas/shared-types';
import { assertPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { mcpApiKeys } from '../../common/db/schema/mcp';
import { users } from '../../common/db/schema/auth';
import { AuditService } from '../audit/audit.service';
import { AuthRepository } from '../auth/auth.repository';
import type { AuthContext, SessionRow } from '../auth/auth.types';
import type { McpKeyCreateDto } from './mcp.schemas';

const KEY_PREFIX = 'mk_live_';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function toCurrentUser(context: {
  user: typeof users.$inferSelect;
  tenant: AuthContext['tenant'];
  permissions: string[];
  isConfigAdmin: boolean;
  dataScope: string;
}): CurrentUser {
  return {
    id: context.user.id,
    username: context.user.username,
    name: context.user.name,
    employeeNo: context.user.employeeNo ?? undefined,
    isConfigAdmin: context.isConfigAdmin,
    permissions: context.permissions,
    dataScope: context.dataScope,
    configVersion: context.tenant.configVersion,
    mustChangePassword: context.user.mustChangePassword,
  };
}

export interface McpApiKeySummary {
  id: string;
  name: string;
  keyId: string;
  userId: string;
  userName?: string;
  username?: string;
  allowedTools: string[];
  rateLimitRpm: number;
  status: string;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

const LAST_USED_UPDATE_INTERVAL_MS = 60_000;

export interface McpKeyAuthResult {
  auth: AuthContext;
  key: typeof mcpApiKeys.$inferSelect;
}

/**
 * MCP Server 访问密钥。
 * 令牌格式 `<keyId>.<secret>`，数据库仅保存 secret 的 SHA-256；认证时还原绑定真实用户的
 * 功能权限、数据范围与字段权限（禁止用服务账号绕过数据权限）。
 */
@Injectable()
export class McpKeyService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuthRepository) private readonly authRepository: AuthRepository,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(auth: AuthContext): Promise<{ items: McpApiKeySummary[] }> {
    assertPermission(auth.currentUser, 'mcp:key:read');
    const condition = auth.currentUser.isConfigAdmin
      ? eq(mcpApiKeys.tenantId, auth.tenant.id)
      : and(eq(mcpApiKeys.tenantId, auth.tenant.id), eq(mcpApiKeys.userId, auth.currentUser.id));
    const rows = await this.db
      .select({
        key: mcpApiKeys,
        userName: users.name,
        username: users.username,
      })
      .from(mcpApiKeys)
      .leftJoin(users, eq(mcpApiKeys.userId, users.id))
      .where(condition)
      .orderBy(desc(mcpApiKeys.createdAt));
    return {
      items: rows.map((row) =>
        this.toSummary(row.key, {
          userName: row.userName ?? undefined,
          username: row.username ?? undefined,
        }),
      ),
    };
  }

  async create(auth: AuthContext, input: McpKeyCreateDto) {
    assertPermission(auth.currentUser, 'mcp:key:write');
    const boundUserId = input.userId ?? auth.currentUser.id;
    if (boundUserId !== auth.currentUser.id && !auth.currentUser.isConfigAdmin) {
      throw new AppException(
        ERROR_CODES.IAM_FORBIDDEN,
        '仅配置管理员可为其他用户创建 MCP 密钥',
        403,
      );
    }
    const userRows = await this.db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, auth.tenant.id), eq(users.id, boundUserId)))
      .limit(1);
    const boundUser = userRows[0];
    if (!boundUser || boundUser.status !== 'active') {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '绑定用户不存在或已停用', 400);
    }
    if (boundUser.isServiceAccount) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        'MCP 密钥必须绑定真实用户，禁止绑定服务账号',
        400,
      );
    }

    const keyId = `${KEY_PREFIX}${randomBytes(9).toString('hex')}`;
    const secret = randomBytes(32).toString('base64url');
    const token = `${keyId}.${secret}`;
    const rows = await this.db
      .insert(mcpApiKeys)
      .values({
        tenantId: auth.tenant.id,
        name: input.name,
        keyId,
        secretHash: sha256Hex(secret),
        userId: boundUserId,
        allowedTools: input.allowedTools ?? [],
        rateLimitRpm: input.rateLimitRpm ?? 120,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        createdBy: auth.currentUser.id,
      })
      .returning();
    const created = rows[0];
    if (!created) throw new Error('创建 MCP 密钥失败');
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      channel: auth.via,
      action: 'mcp.key.create',
      targetType: 'mcp_api_key',
      targetId: created.id,
      detail: { keyId, boundUserId, rateLimitRpm: created.rateLimitRpm },
      result: 'ok',
      ip: auth.session.ip,
    });
    return {
      key: this.toSummary(created, {
        userName: boundUser.name,
        username: boundUser.username,
      }),
      token,
    };
  }

  async revoke(auth: AuthContext, id: string): Promise<{ key: McpApiKeySummary }> {
    assertPermission(auth.currentUser, 'mcp:key:write');
    const existingRows = await this.db
      .select()
      .from(mcpApiKeys)
      .where(and(eq(mcpApiKeys.tenantId, auth.tenant.id), eq(mcpApiKeys.id, id)))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      throw new AppException(ERROR_CODES.NOT_FOUND, 'MCP 密钥不存在', 404);
    }
    if (existing.userId !== auth.currentUser.id && !auth.currentUser.isConfigAdmin) {
      throw new AppException(
        ERROR_CODES.IAM_FORBIDDEN,
        '仅配置管理员可吊销其他用户的 MCP 密钥',
        403,
      );
    }
    const rows = await this.db
      .update(mcpApiKeys)
      .set({ status: 'revoked' })
      .where(and(eq(mcpApiKeys.tenantId, auth.tenant.id), eq(mcpApiKeys.id, id)))
      .returning();
    const updated = rows[0];
    if (!updated) {
      throw new AppException(ERROR_CODES.NOT_FOUND, 'MCP 密钥不存在', 404);
    }
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      channel: auth.via,
      action: 'mcp.key.revoke',
      targetType: 'mcp_api_key',
      targetId: updated.id,
      detail: { keyId: updated.keyId },
      result: 'ok',
      ip: auth.session.ip,
    });
    return { key: this.toSummary(updated) };
  }

  /** 解析并校验 MCP 访问令牌，返回绑定用户的 AuthContext（数据范围/字段权限随用户）。 */
  async authenticate(rawToken: string, ip: string | null): Promise<McpKeyAuthResult> {
    const token = rawToken.trim();
    const separator = token.indexOf('.');
    const keyId = separator > 0 ? token.slice(0, separator) : '';
    const secret = separator > 0 ? token.slice(separator + 1) : '';
    if (!keyId.startsWith(KEY_PREFIX) || secret.length < 20) {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, 'MCP 访问令牌无效', 401);
    }
    const rows = await this.db
      .select()
      .from(mcpApiKeys)
      .where(eq(mcpApiKeys.keyId, keyId))
      .limit(1);
    const key = rows[0];
    if (
      !key ||
      key.status !== 'active' ||
      (key.expiresAt && key.expiresAt.getTime() <= Date.now())
    ) {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, 'MCP 访问令牌无效或已吊销', 401);
    }
    const expected = Buffer.from(key.secretHash, 'hex');
    const actual = createHash('sha256').update(secret).digest();
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new AppException(ERROR_CODES.AUTH_UNAUTHORIZED, 'MCP 访问令牌无效', 401);
    }

    const context = await this.authRepository.getUserContext(key.tenantId, key.userId);
    if (
      !context ||
      context.user.status !== 'active' ||
      context.user.isServiceAccount ||
      context.tenant.status !== 'active'
    ) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '绑定用户或企业已停用', 403);
    }
    const now = new Date();
    if (
      !key.lastUsedAt ||
      now.getTime() - key.lastUsedAt.getTime() >= LAST_USED_UPDATE_INTERVAL_MS
    ) {
      try {
        await this.db.update(mcpApiKeys).set({ lastUsedAt: now }).where(eq(mcpApiKeys.id, key.id));
      } catch {
        // 最近使用时间仅用于观测展示，不阻断认证热路径
      }
    }

    const syntheticSession: SessionRow = {
      id: key.id,
      tenantId: key.tenantId,
      userId: key.userId,
      tokenHash: `mcp:${key.id}`,
      clientType: 'mcp',
      deviceInfo: `mcp:${key.keyId}`,
      ip,
      expiresAt: key.expiresAt ?? new Date(now.getTime() + 24 * 3600 * 1000),
      lastActiveAt: now,
      revokedAt: null,
      createdAt: key.createdAt,
    };
    const auth: AuthContext = {
      user: context.user,
      tenant: context.tenant,
      session: syntheticSession,
      currentUser: toCurrentUser(context),
      via: 'bearer',
    };
    return { auth, key };
  }

  private toSummary(
    row: typeof mcpApiKeys.$inferSelect,
    userMeta?: { userName?: string; username?: string },
  ): McpApiKeySummary {
    return {
      id: row.id,
      name: row.name,
      keyId: row.keyId,
      userId: row.userId,
      ...(userMeta?.userName ? { userName: userMeta.userName } : {}),
      ...(userMeta?.username ? { username: userMeta.username } : {}),
      allowedTools: row.allowedTools,
      rateLimitRpm: row.rateLimitRpm,
      status: row.status,
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    };
  }
}
