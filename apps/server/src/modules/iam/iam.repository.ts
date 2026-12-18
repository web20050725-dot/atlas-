import { and, asc, count, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import {
  roles,
  roleAssignments,
  roleDataScopes,
  roleFieldPerms,
  rolePermissions,
} from '../../common/db/schema/iam';
import { users } from '../../common/db/schema/auth';
import { employments, orgUnits, positions } from '../../common/db/schema/org';
import { objectDefs } from '../../common/db/schema/meta';
import {
  resolveEffectiveRoleHits,
  type ActiveOrg,
  type EffectiveRoleHit,
  type RoleAssignmentCandidate,
} from '../../common/auth/effective-role';
import type { DataScopeType } from './iam.data-scope';

export interface EffectiveAccess {
  userId: string;
  roleHits: EffectiveRoleHit[];
  roleIds: string[];
  roleCodes: string[];
  permissions: string[];
  isConfigAdmin: boolean;
  isSuperAdmin: boolean;
  dataScope: DataScopeType;
  orgIds: string[];
  orgPaths: string[];
  positionIds: string[];
  employments: Array<{
    id: string;
    orgUnitId: string;
    orgCode: string;
    orgName: string;
    orgPath: string;
    positionId: string | null;
    positionCode: string | null;
    positionName: string | null;
    isPrimary: boolean;
  }>;
}

const BUILTIN_PERMISSIONS = [
  'org:tree:read',
  'org:unit:write',
  'org:user:read',
  'org:user:write',
  'org:user:offboard',
  'iam:role:read',
  'iam:role:write',
  'iam:assign:write',
  'iam:explain:read',
  'cfg:changeset:read',
  'cfg:changeset:propose',
  'cfg:changeset:apply',
  'cfg:rollback',
  'kb:manage',
  'kb:read:public',
  'kb:read:sales',
  'kb:read:hr',
  'kb:read:finance',
  'kb:read:production',
  'report:dashboard:read',
  'report:dashboard:write',
  'sys:settings:write',
  'sys:license:write',
  'sys:backup:write',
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
];

const SCOPE_RANK: Record<DataScopeType, number> = {
  self: 0,
  dept: 1,
  direct_subordinate: 2,
  dept_sub: 2,
  orgs: 3,
  custom: 2,
  all: 4,
};

export interface RoleDetail {
  role: typeof roles.$inferSelect;
  permissions: string[];
  dataScopes: Array<typeof roleDataScopes.$inferSelect>;
  fieldPermissions: Array<typeof roleFieldPerms.$inferSelect>;
  assignments: Array<{
    id: string;
    subjectType: string;
    subjectId: string;
    includeSubOrg: boolean;
    subjectName: string;
    subjectCode?: string;
  }>;
}

@Injectable()
export class IamRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async getEffectiveAccess(tenantId: string, userId: string): Promise<EffectiveAccess | null> {
    const userRows = await this.db
      .select({ id: users.id, isSuperAdmin: users.isSuperAdmin })
      .from(users)
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
      .limit(1);
    if (!userRows[0]) return null;

    const employmentRows = await this.db
      .select({
        id: employments.id,
        orgUnitId: employments.orgUnitId,
        positionId: employments.positionId,
        isPrimary: employments.isPrimary,
        orgCode: orgUnits.code,
        orgName: orgUnits.name,
        orgPath: orgUnits.path,
        positionCode: positions.code,
        positionName: positions.name,
      })
      .from(employments)
      .innerJoin(orgUnits, eq(employments.orgUnitId, orgUnits.id))
      .leftJoin(positions, eq(employments.positionId, positions.id))
      .where(
        and(
          eq(employments.tenantId, tenantId),
          eq(employments.userId, userId),
          isNull(employments.endAt),
          eq(orgUnits.status, 'active'),
        ),
      );

    const orgs: ActiveOrg[] = employmentRows.map((row) => ({
      id: row.orgUnitId,
      path: row.orgPath,
    }));
    const positionIds = [
      ...new Set(
        employmentRows.map((row) => row.positionId).filter((id): id is string => Boolean(id)),
      ),
    ];

    const assignmentRows = await this.db
      .select({
        id: roleAssignments.id,
        roleId: roleAssignments.roleId,
        subjectType: roleAssignments.subjectType,
        subjectId: roleAssignments.subjectId,
        includeSubOrg: roleAssignments.includeSubOrg,
        roleCode: roles.code,
        roleStatus: roles.status,
        roleIsConfigAdmin: roles.isConfigAdmin,
        subjectOrgPath: orgUnits.path,
      })
      .from(roleAssignments)
      .innerJoin(roles, eq(roleAssignments.roleId, roles.id))
      .leftJoin(
        orgUnits,
        and(
          eq(roleAssignments.subjectId, orgUnits.id),
          eq(roleAssignments.subjectType, 'org_unit'),
        ),
      )
      .where(and(eq(roleAssignments.tenantId, tenantId), eq(roles.status, 'active')));

    const candidates: RoleAssignmentCandidate[] = assignmentRows.map((row) => ({
      roleId: row.roleId,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      includeSubOrg: row.includeSubOrg,
      subjectOrgPath: row.subjectOrgPath,
    }));
    const roleHits = resolveEffectiveRoleHits({
      userId,
      positionIds,
      orgs,
      assignments: candidates,
    });
    const roleIds = [...new Set(roleHits.map((hit) => hit.roleId))];

    const activeRoles =
      roleIds.length === 0
        ? []
        : await this.db
            .select({ id: roles.id, code: roles.code, isConfigAdmin: roles.isConfigAdmin })
            .from(roles)
            .where(
              and(
                eq(roles.tenantId, tenantId),
                inArray(roles.id, roleIds),
                eq(roles.status, 'active'),
              ),
            );

    const permissionRows =
      roleIds.length === 0
        ? []
        : await this.db
            .select({ roleId: rolePermissions.roleId, code: rolePermissions.permCode })
            .from(rolePermissions)
            .where(
              and(eq(rolePermissions.tenantId, tenantId), inArray(rolePermissions.roleId, roleIds)),
            );

    const scopeRows =
      roleIds.length === 0
        ? []
        : await this.db
            .select({ roleId: roleDataScopes.roleId, scopeType: roleDataScopes.scopeType })
            .from(roleDataScopes)
            .where(
              and(eq(roleDataScopes.tenantId, tenantId), inArray(roleDataScopes.roleId, roleIds)),
            );

    let dataScope: DataScopeType = 'self';
    for (const row of scopeRows) {
      const value = row.scopeType as DataScopeType;
      if (SCOPE_RANK[value] !== undefined && SCOPE_RANK[value] > SCOPE_RANK[dataScope]) {
        dataScope = value;
      }
    }

    return {
      userId,
      roleHits,
      roleIds,
      roleCodes: activeRoles.map((role) => role.code).sort(),
      permissions: [...new Set(permissionRows.map((row) => row.code))].sort(),
      isConfigAdmin: activeRoles.some((role) => role.isConfigAdmin),
      isSuperAdmin: userRows[0]?.isSuperAdmin ?? false,
      dataScope: userRows[0]?.isSuperAdmin ? 'all' : dataScope,
      orgIds: [...new Set(orgs.map((org) => org.id))],
      orgPaths: [...new Set(orgs.map((org) => org.path))],
      positionIds,
      employments: employmentRows.map((row) => ({
        id: row.id,
        orgUnitId: row.orgUnitId,
        orgCode: row.orgCode,
        orgName: row.orgName,
        orgPath: row.orgPath,
        positionId: row.positionId,
        positionCode: row.positionCode,
        positionName: row.positionName,
        isPrimary: row.isPrimary,
      })),
    };
  }

  async listRoles(
    tenantId: string,
  ): Promise<
    Array<typeof roles.$inferSelect & { permissionCount: number; assignmentCount: number }>
  > {
    const roleRows = await this.db
      .select()
      .from(roles)
      .where(eq(roles.tenantId, tenantId))
      .orderBy(asc(roles.createdAt));
    if (roleRows.length === 0) return [];
    const ids = roleRows.map((role) => role.id);
    const permissionCounts = await this.db
      .select({ roleId: rolePermissions.roleId, value: count() })
      .from(rolePermissions)
      .where(and(eq(rolePermissions.tenantId, tenantId), inArray(rolePermissions.roleId, ids)))
      .groupBy(rolePermissions.roleId);
    const assignmentCounts = await this.db
      .select({ roleId: roleAssignments.roleId, value: count() })
      .from(roleAssignments)
      .where(and(eq(roleAssignments.tenantId, tenantId), inArray(roleAssignments.roleId, ids)))
      .groupBy(roleAssignments.roleId);
    const permissionMap = new Map(permissionCounts.map((row) => [row.roleId, Number(row.value)]));
    const assignmentMap = new Map(assignmentCounts.map((row) => [row.roleId, Number(row.value)]));
    return roleRows.map((role) => ({
      ...role,
      permissionCount: permissionMap.get(role.id) ?? 0,
      assignmentCount: assignmentMap.get(role.id) ?? 0,
    }));
  }

  async getRoleDetail(tenantId: string, roleId: string): Promise<RoleDetail | null> {
    const rows = await this.db
      .select()
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.id, roleId)))
      .limit(1);
    const role = rows[0];
    if (!role) return null;

    const [permissions, dataScopes, fieldPermissions, assignmentRows] = await Promise.all([
      this.db
        .select({ code: rolePermissions.permCode })
        .from(rolePermissions)
        .where(and(eq(rolePermissions.tenantId, tenantId), eq(rolePermissions.roleId, roleId)))
        .orderBy(asc(rolePermissions.permCode)),
      this.db
        .select()
        .from(roleDataScopes)
        .where(and(eq(roleDataScopes.tenantId, tenantId), eq(roleDataScopes.roleId, roleId)))
        .orderBy(asc(roleDataScopes.objectCode)),
      this.db
        .select()
        .from(roleFieldPerms)
        .where(and(eq(roleFieldPerms.tenantId, tenantId), eq(roleFieldPerms.roleId, roleId)))
        .orderBy(asc(roleFieldPerms.objectCode), asc(roleFieldPerms.fieldCode)),
      this.db
        .select()
        .from(roleAssignments)
        .where(and(eq(roleAssignments.tenantId, tenantId), eq(roleAssignments.roleId, roleId)))
        .orderBy(asc(roleAssignments.createdAt)),
    ]);

    return {
      role,
      permissions: permissions.map((row) => row.code),
      dataScopes,
      fieldPermissions,
      assignments: await this.resolveAssignmentLabels(tenantId, assignmentRows),
    };
  }

  async listAssignments(tenantId: string, roleId: string) {
    const rows = await this.db
      .select()
      .from(roleAssignments)
      .where(and(eq(roleAssignments.tenantId, tenantId), eq(roleAssignments.roleId, roleId)))
      .orderBy(asc(roleAssignments.createdAt));
    return this.resolveAssignmentLabels(tenantId, rows);
  }

  private async resolveAssignmentLabels(
    tenantId: string,
    rows: Array<typeof roleAssignments.$inferSelect>,
  ): Promise<
    Array<{
      id: string;
      subjectType: string;
      subjectId: string;
      includeSubOrg: boolean;
      subjectName: string;
      subjectCode?: string;
    }>
  > {
    const userIds = rows.filter((row) => row.subjectType === 'user').map((row) => row.subjectId);
    const positionIds = rows
      .filter((row) => row.subjectType === 'position')
      .map((row) => row.subjectId);
    const orgIds = rows.filter((row) => row.subjectType === 'org_unit').map((row) => row.subjectId);
    const [userRows, positionRows, orgRows] = await Promise.all([
      userIds.length
        ? this.db
            .select({ id: users.id, name: users.name, code: users.username })
            .from(users)
            .where(and(eq(users.tenantId, tenantId), inArray(users.id, userIds)))
        : Promise.resolve([]),
      positionIds.length
        ? this.db
            .select({ id: positions.id, name: positions.name, code: positions.code })
            .from(positions)
            .where(and(eq(positions.tenantId, tenantId), inArray(positions.id, positionIds)))
        : Promise.resolve([]),
      orgIds.length
        ? this.db
            .select({ id: orgUnits.id, name: orgUnits.name, code: orgUnits.code })
            .from(orgUnits)
            .where(and(eq(orgUnits.tenantId, tenantId), inArray(orgUnits.id, orgIds)))
        : Promise.resolve([]),
    ]);
    const names = new Map<string, { name: string; code?: string }>();
    for (const row of [...userRows, ...positionRows, ...orgRows]) {
      names.set(row.id, { name: row.name, code: row.code });
    }
    return rows.map((row) => ({
      id: row.id,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      includeSubOrg: row.includeSubOrg,
      subjectName: names.get(row.subjectId)?.name ?? '(已删除)',
      subjectCode: names.get(row.subjectId)?.code,
    }));
  }

  async findActiveUser(tenantId: string, userId: string) {
    const rows = await this.db
      .select({ id: users.id, name: users.name, username: users.username })
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.id, userId),
          eq(users.status, 'active'),
          ne(users.isServiceAccount, true),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async findPosition(tenantId: string, id: string) {
    const rows = await this.db
      .select({ id: positions.id })
      .from(positions)
      .where(
        and(eq(positions.tenantId, tenantId), eq(positions.id, id), eq(positions.status, 'active')),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async findOrgUnit(tenantId: string, id: string) {
    const rows = await this.db
      .select({ id: orgUnits.id })
      .from(orgUnits)
      .where(
        and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, id), eq(orgUnits.status, 'active')),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async addAssignments(
    tenantId: string,
    roleId: string,
    assignments: Array<{ subjectType: string; subjectId: string; includeSubOrg?: boolean }>,
  ) {
    if (assignments.length === 0) return [];
    const rows = await this.db
      .insert(roleAssignments)
      .values(
        assignments.map((assignment) => ({
          tenantId,
          roleId,
          subjectType: assignment.subjectType,
          subjectId: assignment.subjectId,
          includeSubOrg: assignment.includeSubOrg ?? false,
        })),
      )
      .onConflictDoNothing()
      .returning();
    return this.resolveAssignmentLabels(tenantId, rows);
  }

  async removeAssignment(tenantId: string, roleId: string, assignmentId: string): Promise<boolean> {
    const rows = await this.db
      .delete(roleAssignments)
      .where(
        and(
          eq(roleAssignments.tenantId, tenantId),
          eq(roleAssignments.roleId, roleId),
          eq(roleAssignments.id, assignmentId),
        ),
      )
      .returning({ id: roleAssignments.id });
    return rows.length > 0;
  }

  async getUserRoles(tenantId: string, userId: string) {
    return this.getEffectiveAccess(tenantId, userId);
  }

  async listPermissionCatalog(tenantId: string): Promise<string[]> {
    const objects = await this.db
      .select({ code: objectDefs.code, status: objectDefs.status })
      .from(objectDefs)
      .where(eq(objectDefs.tenantId, tenantId));
    const dynamic = new Set<string>(BUILTIN_PERMISSIONS);
    for (const object of objects) {
      for (const action of ['read', 'create', 'update', 'delete', 'import', 'export', 'manage']) {
        dynamic.add(`obj:${object.code}:${action}`);
      }
    }
    return [...dynamic].sort();
  }

  async getRoleDataScopes(tenantId: string, roleIds: string[]) {
    if (roleIds.length === 0) return [];
    return this.db
      .select()
      .from(roleDataScopes)
      .where(and(eq(roleDataScopes.tenantId, tenantId), inArray(roleDataScopes.roleId, roleIds)));
  }

  async getRoleFieldPermissions(tenantId: string, roleIds: string[]) {
    if (roleIds.length === 0) return [];
    return this.db
      .select()
      .from(roleFieldPerms)
      .where(and(eq(roleFieldPerms.tenantId, tenantId), inArray(roleFieldPerms.roleId, roleIds)));
  }

  async countActiveEmployees(tenantId: string): Promise<number> {
    const rows = await this.db
      .select({ value: count() })
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.status, 'active'),
          eq(users.isServiceAccount, false),
        ),
      );
    return Number(rows[0]?.value ?? 0);
  }

  async listUserIdsByOrgPaths(tenantId: string, orgPaths: string[]): Promise<string[]> {
    if (orgPaths.length === 0) return [];
    const rows = await this.db
      .select({ userId: employments.userId })
      .from(employments)
      .innerJoin(orgUnits, eq(employments.orgUnitId, orgUnits.id))
      .where(
        and(
          eq(employments.tenantId, tenantId),
          isNull(employments.endAt),
          sql`${orgUnits.path} <@ ANY(${`{${orgPaths.map((path) => `"${path}"`).join(',')}}`}::ltree[])`,
        ),
      );
    return [...new Set(rows.map((row) => row.userId))];
  }
}
