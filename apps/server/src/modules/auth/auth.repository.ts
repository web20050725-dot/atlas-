import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { inviteTokens, userIdentities, userSessions, users } from '../../common/db/schema/auth';
import { employments, orgUnitTypes, orgUnits, positions } from '../../common/db/schema/org';
import { roleAssignments, rolePermissions, roles } from '../../common/db/schema/iam';
import { systemSettings, tenants } from '../../common/db/schema/system';
import { PermissionCacheService } from '../../common/security/permission-cache.service';
import { IamRepository } from '../iam/iam.repository';

export interface LoginUserRecord {
  user: typeof users.$inferSelect;
  tenant: typeof tenants.$inferSelect;
}

export interface SessionRecord {
  session: typeof userSessions.$inferSelect;
  user: typeof users.$inferSelect;
  tenant: typeof tenants.$inferSelect;
}

export interface UserContextRecord {
  user: typeof users.$inferSelect;
  tenant: typeof tenants.$inferSelect;
  permissions: string[];
  isConfigAdmin: boolean;
  dataScope: string;
  roleIds: string[];
}

export interface InviteRecord {
  invite: typeof inviteTokens.$inferSelect;
  tenant: typeof tenants.$inferSelect;
}

export interface InviteAcceptInput {
  token: string;
  username: string;
  name: string;
  passwordHash: string;
  phone?: string;
}

@Injectable()
export class AuthRepository {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(IamRepository) private readonly iamRepository: IamRepository,
    @Inject(PermissionCacheService) private readonly permissionCache: PermissionCacheService,
  ) {}

  async findLoginUser(username: string): Promise<LoginUserRecord | null> {
    const rows = await this.db
      .select({ user: users, tenant: tenants })
      .from(users)
      .innerJoin(tenants, eq(users.tenantId, tenants.id))
      .where(and(eq(users.username, username), ne(users.status, 'deleted')))
      .orderBy(asc(tenants.createdAt))
      .limit(1);
    return rows[0] ?? null;
  }

  async getDefaultTenantId(): Promise<string | null> {
    const rows = await this.db
      .select({ id: tenants.id })
      .from(tenants)
      .orderBy(asc(tenants.createdAt))
      .limit(1);
    return rows[0]?.id ?? null;
  }

  async createSession(input: {
    tenantId: string;
    userId: string;
    tokenHash: string;
    clientType: string;
    deviceInfo?: string;
    ip?: string;
    expiresAt: Date;
  }): Promise<typeof userSessions.$inferSelect> {
    const rows = await this.db
      .insert(userSessions)
      .values({
        tenantId: input.tenantId,
        userId: input.userId,
        tokenHash: input.tokenHash,
        clientType: input.clientType,
        deviceInfo: input.deviceInfo,
        ip: input.ip,
        expiresAt: input.expiresAt,
      })
      .returning();
    const session = rows[0];
    if (!session) {
      throw new Error('创建会话失败');
    }
    return session;
  }

  async findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const rows = await this.db
      .select({ session: userSessions, user: users, tenant: tenants })
      .from(userSessions)
      .innerJoin(users, eq(userSessions.userId, users.id))
      .innerJoin(tenants, eq(userSessions.tenantId, tenants.id))
      .where(
        and(
          eq(userSessions.tokenHash, tokenHash),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, new Date()),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async touchSession(sessionId: string, expiresAt: Date): Promise<void> {
    await this.db
      .update(userSessions)
      .set({ lastActiveAt: new Date(), expiresAt })
      .where(eq(userSessions.id, sessionId));
  }

  async revokeSession(tenantId: string, sessionId: string, userId?: string): Promise<void> {
    await this.db
      .update(userSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(userSessions.tenantId, tenantId),
          eq(userSessions.id, sessionId),
          isNull(userSessions.revokedAt),
          ...(userId ? [eq(userSessions.userId, userId)] : []),
        ),
      );
  }

  async revokeAllUserSessions(
    tenantId: string,
    userId: string,
    exceptSessionId?: string,
  ): Promise<void> {
    await this.db
      .update(userSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(userSessions.tenantId, tenantId),
          eq(userSessions.userId, userId),
          isNull(userSessions.revokedAt),
          ...(exceptSessionId ? [ne(userSessions.id, exceptSessionId)] : []),
        ),
      );
  }

  async listSessions(
    tenantId: string,
    userId: string,
  ): Promise<Array<typeof userSessions.$inferSelect>> {
    return this.db
      .select()
      .from(userSessions)
      .where(
        and(
          eq(userSessions.tenantId, tenantId),
          eq(userSessions.userId, userId),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(userSessions.lastActiveAt));
  }

  async updatePassword(tenantId: string, userId: string, passwordHash: string): Promise<void> {
    await this.db
      .update(users)
      .set({ passwordHash, mustChangePassword: false, updatedAt: new Date() })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)));
  }

  async markLogin(tenantId: string, userId: string): Promise<void> {
    await this.db
      .update(users)
      .set({ lastLoginAt: new Date(), updatedAt: new Date() })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)));
  }

  async getUserContext(tenantId: string, userId: string): Promise<UserContextRecord | null> {
    const rows = await this.db
      .select({ user: users, tenant: tenants })
      .from(users)
      .innerJoin(tenants, eq(users.tenantId, tenants.id))
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return null;
    }

    const cacheKey = `perm:${tenantId}:${row.tenant.configVersion}:${userId}`;
    const cached = await this.permissionCache.get<{
      permissions: string[];
      isConfigAdmin: boolean;
      dataScope: string;
      roleIds: string[];
    }>(cacheKey);
    if (cached) {
      return {
        user: row.user,
        tenant: row.tenant,
        permissions: cached.permissions,
        isConfigAdmin: row.user.isSuperAdmin || cached.isConfigAdmin,
        dataScope: row.user.isSuperAdmin ? 'all' : cached.dataScope,
        roleIds: cached.roleIds,
      };
    }

    const access = await this.iamRepository.getEffectiveAccess(tenantId, userId);
    const context: UserContextRecord = {
      user: row.user,
      tenant: row.tenant,
      permissions: access?.permissions ?? [],
      isConfigAdmin: row.user.isSuperAdmin || (access?.isConfigAdmin ?? false),
      dataScope: row.user.isSuperAdmin ? 'all' : (access?.dataScope ?? 'self'),
      roleIds: access?.roleIds ?? [],
    };
    await this.permissionCache.set(
      cacheKey,
      {
        permissions: context.permissions,
        isConfigAdmin: context.isConfigAdmin,
        dataScope: context.dataScope,
        roleIds: context.roleIds,
      },
      600,
    );
    return context;
  }

  async findInviteByToken(token: string): Promise<InviteRecord | null> {
    const rows = await this.db
      .select({ invite: inviteTokens, tenant: tenants })
      .from(inviteTokens)
      .innerJoin(tenants, eq(inviteTokens.tenantId, tenants.id))
      .where(eq(inviteTokens.token, token))
      .limit(1);
    return rows[0] ?? null;
  }

  async acceptInvite(input: InviteAcceptInput): Promise<{
    user: typeof users.$inferSelect;
    tenant: typeof tenants.$inferSelect;
  }> {
    return this.db.transaction(async (tx) => {
      const inviteRows = await tx
        .select({ invite: inviteTokens, tenant: tenants })
        .from(inviteTokens)
        .innerJoin(tenants, eq(inviteTokens.tenantId, tenants.id))
        .where(eq(inviteTokens.token, input.token))
        .for('update')
        .limit(1);
      const inviteRow = inviteRows[0];
      if (!inviteRow) {
        throw new Error('INVITE_NOT_FOUND');
      }
      const invite = inviteRow.invite;
      if (inviteRow.tenant.status !== 'active') {
        throw new Error('INVITE_NOT_FOUND');
      }
      if (invite.expiresAt.getTime() <= Date.now()) {
        throw new Error('INVITE_EXPIRED');
      }
      if (invite.maxUses !== null && invite.usedCount >= invite.maxUses) {
        throw new Error('INVITE_EXHAUSTED');
      }

      const existing = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.tenantId, invite.tenantId), eq(users.username, input.username)))
        .limit(1);
      if (existing.length > 0) {
        throw new Error('USERNAME_CONFLICT');
      }

      const userRows = await tx
        .insert(users)
        .values({
          tenantId: invite.tenantId,
          username: input.username,
          name: input.name,
          phone: input.phone,
          passwordHash: input.passwordHash,
          mustChangePassword: false,
        })
        .returning();
      const user = userRows[0];
      if (!user) {
        throw new Error('CREATE_USER_FAILED');
      }

      if (invite.orgUnitId) {
        const orgRows = await tx
          .select({ id: orgUnits.id })
          .from(orgUnits)
          .where(and(eq(orgUnits.tenantId, invite.tenantId), eq(orgUnits.id, invite.orgUnitId)))
          .limit(1);
        if (orgRows.length > 0) {
          let positionId: string | null = null;
          if (invite.positionId) {
            const positionRows = await tx
              .select({ id: positions.id })
              .from(positions)
              .where(
                and(eq(positions.tenantId, invite.tenantId), eq(positions.id, invite.positionId)),
              )
              .limit(1);
            positionId = positionRows[0]?.id ?? null;
          }
          await tx.insert(employments).values({
            tenantId: invite.tenantId,
            userId: user.id,
            orgUnitId: invite.orgUnitId,
            positionId,
            isPrimary: true,
          });
        }
      }

      if (invite.roleIds.length > 0) {
        const validRoles = await tx
          .select({ id: roles.id })
          .from(roles)
          .where(
            and(
              eq(roles.tenantId, invite.tenantId),
              inArray(roles.id, invite.roleIds),
              eq(roles.status, 'active'),
            ),
          );
        if (validRoles.length > 0) {
          await tx.insert(roleAssignments).values(
            validRoles.map((role) => ({
              tenantId: invite.tenantId,
              roleId: role.id,
              subjectType: 'user',
              subjectId: user.id,
            })),
          );
        }
      }

      await tx
        .update(inviteTokens)
        .set({ usedCount: sql`${inviteTokens.usedCount} + 1` })
        .where(eq(inviteTokens.id, invite.id));

      return { user, tenant: inviteRow.tenant };
    });
  }

  async listIdentities(tenantId: string, userId: string) {
    return this.db
      .select()
      .from(userIdentities)
      .where(
        and(
          eq(userIdentities.tenantId, tenantId),
          eq(userIdentities.userId, userId),
          eq(userIdentities.status, 'active'),
        ),
      )
      .orderBy(desc(userIdentities.boundAt));
  }

  async revokeIdentity(tenantId: string, userId: string, identityId: string): Promise<boolean> {
    const rows = await this.db
      .update(userIdentities)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(
        and(
          eq(userIdentities.tenantId, tenantId),
          eq(userIdentities.userId, userId),
          eq(userIdentities.id, identityId),
          eq(userIdentities.status, 'active'),
        ),
      )
      .returning({ id: userIdentities.id });
    return rows.length > 0;
  }

  async getBootstrapState(): Promise<{
    initialized: boolean;
    tenantId: string | null;
  }> {
    const settingRows = await this.db
      .select({ tenantId: systemSettings.tenantId })
      .from(systemSettings)
      .where(
        and(eq(systemSettings.category, 'system'), eq(systemSettings.key, 'bootstrap.completed')),
      )
      .limit(1);
    if (settingRows[0]) {
      return { initialized: true, tenantId: settingRows[0].tenantId };
    }

    const tenantRows = await this.db
      .select({ id: tenants.id })
      .from(tenants)
      .orderBy(asc(tenants.createdAt))
      .limit(1);
    return {
      initialized: tenantRows.length > 0,
      tenantId: tenantRows[0]?.id ?? null,
    };
  }

  async createInitialTenant(input: {
    companyName: string;
    adminUsername: string;
    adminName: string;
    adminPasswordHash: string;
  }): Promise<{
    tenantId: string;
    adminUserId: string;
  } | null> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('atlas:system:bootstrap'))`);

      const existing = await tx.select({ value: count() }).from(tenants);
      if (Number(existing[0]?.value ?? 0) > 0) {
        return null;
      }

      const tenantRows = await tx
        .insert(tenants)
        .values({
          name: input.companyName,
          code: 'default',
        })
        .returning({ id: tenants.id });
      const tenantId = tenantRows[0]?.id;
      if (!tenantId) {
        throw new Error('创建租户失败');
      }

      const roleRows = await tx
        .insert(roles)
        .values([
          {
            tenantId,
            code: 'super_admin',
            name: '超级管理员',
            description: '系统初始化时创建的内置角色，拥有全部权限',
            isBuiltin: true,
            isConfigAdmin: true,
          },
          {
            tenantId,
            code: 'config_admin',
            name: '配置管理员',
            description: '可发布配置变更、维护组织与权限',
            isBuiltin: true,
            isConfigAdmin: true,
          },
          {
            tenantId,
            code: 'manager',
            name: '部门 / 车间主管',
            description: '查看本部门及下级组织数据，管理本部门人员',
            isBuiltin: true,
            isConfigAdmin: false,
          },
          {
            tenantId,
            code: 'team_leader',
            name: '班组长',
            description: '查看本班组数据并处理待办',
            isBuiltin: true,
            isConfigAdmin: false,
          },
          {
            tenantId,
            code: 'staff',
            name: '普通员工',
            description: '查看本人数据并提交业务单据',
            isBuiltin: true,
            isConfigAdmin: false,
          },
        ])
        .returning({ id: roles.id, code: roles.code });
      const roleId = roleRows.find((role) => role.code === 'super_admin')?.id;
      const permissionSeeds: Record<string, string[]> = {
        super_admin: ['*'],
        config_admin: [
          'workspace:dashboard:read',
          'flow:task:read',
          'org:tree:read',
          'org:unit:read',
          'org:unit:write',
          'org:user:read',
          'org:user:write',
          'iam:role:read',
          'iam:assign:write',
          'iam:explain:read',
          'meta:object:read',
          'meta:form:read',
          'flow:definition:read',
          'template:read',
          'automation:rule:read',
          'ai:agent:read',
          'system:settings:read',
          'cfg:changeset:read',
          'cfg:changeset:propose',
          'cfg:changeset:apply',
          'cfg:rollback',
          'report:dashboard:read',
          'report:dashboard:write',
          'sys:audit:read',
          'mcp:key:read',
          'mcp:key:write',
          'mcp:server:read',
          'mcp:server:write',
          'collab:read',
          'collab:announcement:manage',
          'collab:report:review',
          'collab:project:manage',
          'collab:doc:manage',
        ],
        manager: [
          'workspace:dashboard:read',
          'flow:task:read',
          'org:tree:read',
          'org:user:read',
          'iam:explain:read',
          'report:dashboard:read',
          'kb:read:public',
          'kb:read:production',
          'collab:read',
          'collab:announcement:manage',
          'collab:report:review',
          'collab:project:manage',
          'collab:doc:manage',
        ],
        team_leader: [
          'workspace:dashboard:read',
          'flow:task:read',
          'org:tree:read',
          'org:user:read',
          'kb:read:public',
          'kb:read:production',
          'report:dashboard:read',
          'collab:read',
          'collab:report:review',
        ],
        staff: [
          'workspace:dashboard:read',
          'flow:task:read',
          'org:tree:read',
          'kb:read:public',
          'report:dashboard:read',
          'collab:read',
        ],
      };
      const permissionValues = roleRows.flatMap((role) =>
        (permissionSeeds[role.code] ?? []).map((permCode) => ({
          tenantId,
          roleId: role.id,
          permCode,
        })),
      );
      if (permissionValues.length > 0) {
        await tx.insert(rolePermissions).values(permissionValues);
      }

      const userRows = await tx
        .insert(users)
        .values({
          tenantId,
          username: input.adminUsername,
          name: input.adminName,
          passwordHash: input.adminPasswordHash,
          isSuperAdmin: true,
          mustChangePassword: false,
        })
        .returning({ id: users.id });
      const adminUserId = userRows[0]?.id;
      if (!adminUserId) {
        throw new Error('创建管理员失败');
      }

      await tx.insert(orgUnitTypes).values([
        { tenantId, code: 'group', name: '集团', allowedParents: [], sort: 10, isBuiltin: true },
        {
          tenantId,
          code: 'company',
          name: '公司',
          allowedParents: ['group'],
          sort: 20,
          isBuiltin: true,
        },
        {
          tenantId,
          code: 'dept',
          name: '部门',
          allowedParents: ['company', 'dept', 'factory'],
          sort: 30,
          isBuiltin: true,
        },
        {
          tenantId,
          code: 'factory',
          name: '工厂',
          allowedParents: ['company', 'group'],
          sort: 40,
          isBuiltin: true,
        },
        {
          tenantId,
          code: 'workshop',
          name: '车间',
          allowedParents: ['factory', 'company'],
          sort: 50,
          isBuiltin: true,
        },
        {
          tenantId,
          code: 'line',
          name: '产线',
          allowedParents: ['workshop', 'factory'],
          sort: 60,
          isBuiltin: true,
        },
        {
          tenantId,
          code: 'team',
          name: '班组',
          allowedParents: ['line', 'workshop', 'dept'],
          sort: 70,
          isBuiltin: true,
        },
        {
          tenantId,
          code: 'station',
          name: '工位',
          allowedParents: ['line', 'team'],
          sort: 80,
          isBuiltin: true,
        },
        {
          tenantId,
          code: 'warehouse',
          name: '仓库',
          allowedParents: ['factory', 'company'],
          sort: 90,
          isBuiltin: true,
        },
      ]);

      if (roleId) {
        await tx.insert(roleAssignments).values({
          tenantId,
          roleId,
          subjectType: 'user',
          subjectId: adminUserId,
        });
      }

      await tx.insert(systemSettings).values({
        tenantId,
        category: 'system',
        key: 'bootstrap.completed',
        valueJson: { completedAt: new Date().toISOString() },
        updatedBy: adminUserId,
      });

      return { tenantId, adminUserId };
    });
  }
}
