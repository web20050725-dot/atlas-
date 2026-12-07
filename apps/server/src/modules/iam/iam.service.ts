import { and, eq, inArray, sql } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES, type CurrentUser } from '@atlas/shared-types';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { orgUnits } from '../../common/db/schema/org';
import { records } from '../../common/db/schema/meta';
import { flowTasks } from '../../common/db/schema/flow';
import { users } from '../../common/db/schema/auth';
import { PermissionCacheService } from '../../common/security/permission-cache.service';
import { assertPermission, hasPermission } from '../../common/auth/permissions';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import {
  buildDataScopeSql,
  defaultFieldAccess,
  mergeFieldAccess,
  sanitizeRecordData,
  type DataScopePlan,
  type DataScopeType,
  type FieldAccess,
  type RoleDataScopeConfig,
} from './iam.data-scope';
import { IamRepository } from './iam.repository';
import type { ExplainInput, GrantAssignmentsInput } from './iam.schemas';

const PERMISSION_CACHE_TTL_SECONDS = 600;

@Injectable()
export class IamService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(IamRepository) private readonly repository: IamRepository,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PermissionCacheService) private readonly cache: PermissionCacheService,
  ) {}

  assertPermission(user: CurrentUser, code: string): void {
    assertPermission(user, code);
  }

  can(user: CurrentUser, code: string): boolean {
    return hasPermission(user, code);
  }

  async listRoles(auth: AuthContext) {
    this.assertPermission(auth.currentUser, 'iam:role:read');
    return { items: await this.repository.listRoles(auth.tenant.id) };
  }

  async getRole(auth: AuthContext, roleId: string) {
    this.assertPermission(auth.currentUser, 'iam:role:read');
    const detail = await this.repository.getRoleDetail(auth.tenant.id, roleId);
    if (!detail) throw new AppException(ERROR_CODES.NOT_FOUND, '角色不存在', 404);
    return detail;
  }

  async permissionCatalog(auth: AuthContext) {
    this.assertPermission(auth.currentUser, 'iam:role:read');
    return { items: await this.repository.listPermissionCatalog(auth.tenant.id) };
  }

  async listAssignments(auth: AuthContext, roleId: string) {
    this.assertPermission(auth.currentUser, 'iam:role:read');
    await this.ensureRole(auth.tenant.id, roleId);
    return { items: await this.repository.listAssignments(auth.tenant.id, roleId) };
  }

  async grantAssignments(auth: AuthContext, roleId: string, input: GrantAssignmentsInput) {
    this.assertPermission(auth.currentUser, 'iam:assign:write');
    await this.ensureRole(auth.tenant.id, roleId);
    const assignments = 'assignments' in input ? input.assignments : [input];
    for (const assignment of assignments) {
      await this.assertSubject(auth.tenant.id, assignment);
    }
    const items = await this.repository.addAssignments(auth.tenant.id, roleId, assignments);
    await this.invalidateUsersForAssignments(auth.tenant.id, assignments);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      action: 'iam.assignment.create',
      targetType: 'role',
      targetId: roleId,
      result: 'ok',
      detail: { assignments },
    });
    return { items };
  }

  async removeAssignment(auth: AuthContext, roleId: string, assignmentId: string) {
    this.assertPermission(auth.currentUser, 'iam:assign:write');
    await this.ensureRole(auth.tenant.id, roleId);
    const removed = await this.repository.removeAssignment(auth.tenant.id, roleId, assignmentId);
    if (!removed) throw new AppException(ERROR_CODES.NOT_FOUND, '角色授予不存在', 404);
    // 角色成员变化不改变 config_version，需主动清理该角色相关缓存。
    await this.cache.deleteByPrefix(`perm:${auth.tenant.id}:`);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      action: 'iam.assignment.delete',
      targetType: 'role_assignment',
      targetId: assignmentId,
      result: 'ok',
      detail: { roleId },
    });
    return { removed: true };
  }

  async explain(auth: AuthContext, input: ExplainInput) {
    this.assertPermission(auth.currentUser, 'iam:explain:read');
    const access = await this.repository.getUserRoles(auth.tenant.id, input.userId);
    if (!access) throw new AppException(ERROR_CODES.NOT_FOUND, '用户不存在', 404);

    const userRows = await this.db
      .select({ id: users.id, name: users.name, username: users.username })
      .from(users)
      .where(and(eq(users.tenantId, auth.tenant.id), eq(users.id, input.userId)))
      .limit(1);
    const user = userRows[0];

    const roleRows = await this.repository.listRoles(auth.tenant.id);
    const roleById = new Map(roleRows.map((role) => [role.id, role]));
    const roleDetail = await Promise.all(
      access.roleIds.map(async (roleId) => {
        const detail = await this.repository.getRoleDetail(auth.tenant.id, roleId);
        return detail;
      }),
    );
    const roleMap = new Map(
      roleDetail
        .filter((detail): detail is NonNullable<typeof detail> => detail !== null)
        .map((detail) => [detail.role.id, detail] as const),
    );

    const permissionCode = `obj:${input.objectCode}:${input.action}`;
    const grantingRoles = access.roleIds.filter((roleId) => {
      const detail = roleMap.get(roleId);
      return (
        detail?.permissions.includes('*') ||
        detail?.permissions.includes(permissionCode) ||
        detail?.permissions.includes(`${input.objectCode}:${input.action}`)
      );
    });
    const allowed =
      access.isSuperAdmin ||
      access.isConfigAdmin ||
      access.permissions.includes('*') ||
      access.permissions.includes(permissionCode) ||
      grantingRoles.length > 0;

    const scopes = await this.resolveScopes(auth.tenant.id, access.roleIds, input.objectCode);
    const plan = buildDataScopeSql(
      {
        userId: access.userId,
        userOrgIds: access.orgIds,
        userOrgPaths: access.orgPaths,
        scopes,
      },
      'records',
    );

    let recordMatch: { recordId: string; matched: boolean; approvalAutoGrant: boolean } | null =
      null;
    if (input.recordId) {
      const recordRows = await this.db
        .select({
          id: records.id,
          ownerUserId: records.ownerUserId,
          ownerOrgId: records.ownerOrgId,
          createdBy: records.createdBy,
          data: records.data,
        })
        .from(records)
        .where(
          and(
            eq(records.tenantId, auth.tenant.id),
            eq(records.id, input.recordId),
            eq(records.objectCode, input.objectCode),
          ),
        )
        .limit(1);
      const record = recordRows[0];
      if (record) {
        let matched = plan.unrestricted;
        if (!matched) {
          const checked = await this.db
            .select({ id: records.id })
            .from(records)
            .where(
              and(eq(records.tenantId, auth.tenant.id), eq(records.id, record.id), plan.condition),
            )
            .limit(1);
          matched = checked.length > 0;
        }
        const tasks = await this.db
          .select({ id: flowTasks.id })
          .from(flowTasks)
          .where(
            and(
              eq(flowTasks.tenantId, auth.tenant.id),
              eq(flowTasks.recordId, record.id),
              eq(flowTasks.assigneeId, input.userId),
            ),
          )
          .limit(1);
        recordMatch = {
          recordId: record.id,
          matched,
          approvalAutoGrant: tasks.length > 0,
        };
      } else {
        recordMatch = { recordId: input.recordId, matched: false, approvalAutoGrant: false };
      }
    }

    const fieldPermissions = await this.getFieldAccessMap(
      auth.tenant.id,
      input.userId,
      input.objectCode,
      {
        canCreate: allowed && input.action === 'create',
        canUpdate: allowed && input.action === 'update',
        canRead: allowed && input.action === 'read',
      },
    );
    const fieldDetails = [...fieldPermissions.entries()].map(([fieldCode, fieldAccess]) => ({
      fieldCode,
      access: fieldAccess,
      sourceRoles: access.roleIds.filter((roleId) => {
        const detail = roleMap.get(roleId);
        return detail?.fieldPermissions.some(
          (permission) =>
            permission.objectCode === input.objectCode && permission.fieldCode === fieldCode,
        );
      }),
    }));

    return {
      user: user ? { id: user.id, name: user.name, username: user.username } : { id: input.userId },
      employments: access.employments,
      roles: access.roleHits.map((hit) => {
        const role = roleById.get(hit.roleId);
        return {
          ...hit,
          role: role ? { id: hit.roleId, code: role.code, name: role.name } : undefined,
        };
      }),
      permission: {
        required: permissionCode,
        allowed,
        grantedByRoles: grantingRoles.map((roleId) => roleMap.get(roleId)?.role.code ?? roleId),
        superAdmin: access.isSuperAdmin,
      },
      dataScope: {
        objectCode: input.objectCode,
        userOrgIds: access.orgIds,
        scopes: plan.matchedScopes.map((scope) => ({
          roleId: scope.roleId,
          roleCode: roleMap.get(scope.roleId)?.role.code,
          scopeType: scope.scopeType,
        })),
        unrestricted: plan.unrestricted,
        recordMatch,
        approvalAutoGrant: recordMatch?.approvalAutoGrant ?? false,
      },
      fields: fieldDetails,
    };
  }

  async getDataScopePlan(
    tenantId: string,
    userId: string,
    objectCode: string,
  ): Promise<
    DataScopePlan & {
      access: NonNullable<Awaited<ReturnType<IamRepository['getEffectiveAccess']>>>;
    }
  > {
    const access = await this.repository.getEffectiveAccess(tenantId, userId);
    if (!access) throw new AppException(ERROR_CODES.NOT_FOUND, '用户不存在', 404);
    if (access.isSuperAdmin) {
      return {
        access,
        unrestricted: true,
        condition: sql`true`,
        matchedScopes: [],
      };
    }
    const scopes = await this.resolveScopes(tenantId, access.roleIds, objectCode);
    return {
      access,
      ...buildDataScopeSql({
        userId,
        userOrgIds: access.orgIds,
        userOrgPaths: access.orgPaths,
        scopes,
      }),
    };
  }

  async getFieldAccessMap(
    tenantId: string,
    userId: string,
    objectCode: string,
    flags: { canCreate: boolean; canUpdate: boolean; canRead: boolean },
  ): Promise<Map<string, FieldAccess>> {
    const access = await this.repository.getEffectiveAccess(tenantId, userId);
    if (!access) return new Map();
    const rolePerms = await this.repository.getRoleFieldPermissions(tenantId, access.roleIds);
    const accessByField = new Map<string, FieldAccess>();
    const defaultAccess = defaultFieldAccess(flags);
    for (const permission of rolePerms) {
      if (permission.objectCode !== objectCode && permission.objectCode !== '*') continue;
      const current = accessByField.get(permission.fieldCode) ?? defaultAccess;
      accessByField.set(
        permission.fieldCode,
        mergeFieldAccess(current, permission.access as FieldAccess),
      );
    }
    return accessByField;
  }

  sanitizeData(
    data: Record<string, unknown>,
    accessByField: ReadonlyMap<string, FieldAccess>,
  ): Record<string, unknown> {
    return sanitizeRecordData(data, accessByField);
  }

  assertFieldsWritable(
    data: Record<string, unknown>,
    accessByField: ReadonlyMap<string, FieldAccess>,
  ): void {
    const readonly = Object.keys(data).filter((field) => {
      const access = accessByField.get(field);
      return access === 'hidden' || access === 'read';
    });
    if (readonly.length > 0) {
      throw new AppException(ERROR_CODES.IAM_FIELD_READONLY, '提交字段包含只读或隐藏字段', 403, {
        fields: readonly,
      });
    }
  }

  async cacheKey(tenantId: string, configVersion: number, userId: string): Promise<string> {
    return `perm:${tenantId}:${configVersion}:${userId}`;
  }

  async getCachedAccess(tenantId: string, configVersion: number, userId: string) {
    return this.cache.get<Awaited<ReturnType<IamRepository['getEffectiveAccess']>>>(
      await this.cacheKey(tenantId, configVersion, userId),
    );
  }

  async setCachedAccess(
    tenantId: string,
    configVersion: number,
    userId: string,
    access: NonNullable<Awaited<ReturnType<IamRepository['getEffectiveAccess']>>>,
  ): Promise<void> {
    await this.cache.set(
      await this.cacheKey(tenantId, configVersion, userId),
      access,
      PERMISSION_CACHE_TTL_SECONDS,
    );
  }

  async invalidateUser(tenantId: string, configVersion: number, userId: string): Promise<void> {
    await this.cache.delete(await this.cacheKey(tenantId, configVersion, userId));
  }

  private async resolveScopes(
    tenantId: string,
    roleIds: string[],
    objectCode: string,
  ): Promise<RoleDataScopeConfig[]> {
    const rows = await this.repository.getRoleDataScopes(tenantId, roleIds);
    const byRoleObject = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      if (row.objectCode !== objectCode && row.objectCode !== '*') continue;
      const key = `${row.roleId}:${row.objectCode}`;
      const current = byRoleObject.get(key);
      // 同一角色对象优先精确匹配；精确与通配各保留一条。
      if (!current) byRoleObject.set(key, row);
    }
    const scopedRows = [...byRoleObject.values()].filter((row) => {
      if (row.objectCode === objectCode) return true;
      return !byRoleObject.has(`${row.roleId}:${objectCode}`);
    });
    const ids = [...new Set(scopedRows.flatMap((row) => row.orgUnitIds))];
    const orgRows =
      ids.length > 0
        ? await this.db
            .select({ id: orgUnits.id, path: orgUnits.path })
            .from(orgUnits)
            .where(and(eq(orgUnits.tenantId, tenantId), inArray(orgUnits.id, ids)))
        : [];
    const pathById = new Map(orgRows.map((row) => [row.id, row.path]));
    return scopedRows.map((row) => ({
      roleId: row.roleId,
      objectCode: row.objectCode,
      scopeType: row.scopeType as DataScopeType,
      orgUnitPaths: row.orgUnitIds
        .map((id) => pathById.get(id))
        .filter((path): path is string => Boolean(path)),
      conditionAst: row.conditionAst,
    }));
  }

  private async ensureRole(tenantId: string, roleId: string) {
    const role = (await this.repository.listRoles(tenantId)).find((item) => item.id === roleId);
    if (!role) throw new AppException(ERROR_CODES.NOT_FOUND, '角色不存在', 404);
    return role;
  }

  private async assertSubject(
    tenantId: string,
    assignment: { subjectType: string; subjectId: string },
  ) {
    if (assignment.subjectType === 'user') {
      const user = await this.repository.findActiveUser(tenantId, assignment.subjectId);
      if (!user)
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '授予对象用户不存在或已停用', 400);
      return;
    }
    if (assignment.subjectType === 'position') {
      const position = await this.repository.findPosition(tenantId, assignment.subjectId);
      if (!position)
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '授予对象岗位不存在', 400);
      return;
    }
    const org = await this.repository.findOrgUnit(tenantId, assignment.subjectId);
    if (!org) throw new AppException(ERROR_CODES.VALIDATION_FAILED, '授予对象组织不存在', 400);
  }

  private async invalidateUsersForAssignments(
    tenantId: string,
    assignments: Array<{ subjectType: string; subjectId: string; includeSubOrg?: boolean }>,
  ): Promise<void> {
    const userIds = new Set<string>();
    for (const assignment of assignments) {
      if (assignment.subjectType === 'user') {
        userIds.add(assignment.subjectId);
      } else if (assignment.subjectType === 'org_unit') {
        const rows = await this.db
          .select({ path: orgUnits.path })
          .from(orgUnits)
          .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, assignment.subjectId)))
          .limit(1);
        const path = rows[0]?.path;
        if (path) {
          const ids = assignment.includeSubOrg
            ? await this.repository.listUserIdsByOrgPaths(tenantId, [path])
            : (
                await this.db
                  .select({ userId: sql<string>`e.user_id` })
                  .from(sql`employments e`)
                  .where(
                    sql`e.tenant_id = ${tenantId} AND e.org_unit_id = ${assignment.subjectId} AND e.end_at IS NULL`,
                  )
              ).map((row) => row.userId);
          for (const id of ids) userIds.add(id);
        }
      } else {
        const rows = await this.db
          .select({ userId: sql<string>`e.user_id` })
          .from(sql`employments e`)
          .where(
            sql`e.tenant_id = ${tenantId} AND e.position_id = ${assignment.subjectId} AND e.end_at IS NULL`,
          );
        for (const row of rows) userIds.add(row.userId);
      }
    }
    for (const userId of userIds) {
      void userId;
    }
    if (userIds.size > 0) {
      await this.cache.deleteByPrefix(`perm:${tenantId}:`);
    }
  }
}
