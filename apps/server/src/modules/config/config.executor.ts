import { randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AtomicOp } from '@atlas/changeset';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { Database } from '../../common/db/db';
import { AesGcmService } from '../../common/security/aes-gcm.service';
import {
  assertOutboundUrlAllowed,
  parseOutboundAllowHosts,
} from '../../common/security/outbound-url.guard';
import {
  orgUnitTypes,
  orgUnits,
  positions,
  jobGrades,
  employments,
} from '../../common/db/schema/org';
import {
  roles,
  roleAssignments,
  roleDataScopes,
  roleFieldPerms,
  rolePermissions,
} from '../../common/db/schema/iam';
import { objectDefs, objectViews, publicForms } from '../../common/db/schema/meta';
import { tenantPlugins } from '../../common/db/schema/inventory';
import { flowDefs } from '../../common/db/schema/flow';
import { automations } from '../../common/db/schema/automation';
import { dashboards } from '../../common/db/schema/report';
import { systemSettings } from '../../common/db/schema/system';
import { mcpServers } from '../../common/db/schema/mcp';
import { notifyRobots } from '../../common/db/schema/notify-robot';
import { buildOrgPath, isDescendantPath, orgPathSegment } from '../org/org.domain';

export type ConfigTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

type JsonObject = Record<string, unknown>;

function fail(message: string, details?: unknown): never {
  throw new AppException(ERROR_CODES.CFG_VALIDATION_FAILED, message, 400, details);
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function findOrgByCode(tx: ConfigTransaction, tenantId: string, code: string) {
  const rows = await tx
    .select()
    .from(orgUnits)
    .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.code, code)))
    .limit(1);
  return rows[0] ?? null;
}

async function findRoleByCode(tx: ConfigTransaction, tenantId: string, code: string) {
  const rows = await tx
    .select()
    .from(roles)
    .where(and(eq(roles.tenantId, tenantId), eq(roles.code, code)))
    .limit(1);
  return rows[0] ?? null;
}

async function findObjectByCode(tx: ConfigTransaction, tenantId: string, code: string) {
  const rows = await tx
    .select()
    .from(objectDefs)
    .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.code, code)))
    .limit(1);
  return rows[0] ?? null;
}

async function findFlowByCode(tx: ConfigTransaction, tenantId: string, code: string) {
  const rows = await tx
    .select()
    .from(flowDefs)
    .where(and(eq(flowDefs.tenantId, tenantId), eq(flowDefs.code, code)))
    .orderBy(desc(flowDefs.version))
    .limit(1);
  return rows[0] ?? null;
}

function getObjectSchema(object: typeof objectDefs.$inferSelect): JsonObject {
  return asObject(object.schemaJson);
}

function getFields(schema: JsonObject): JsonObject[] {
  return asArray(schema.fields).map(asObject);
}

function getSubtables(schema: JsonObject): JsonObject[] {
  return asArray(schema.subtables).map(asObject);
}

function getFlowDefinition(flow: typeof flowDefs.$inferSelect): JsonObject {
  return asObject(flow.definitionJson);
}

function findNode(root: JsonObject | undefined, nodeId: string): JsonObject | null {
  if (!root || typeof root !== 'object') return null;
  if (root.id === nodeId) return root;
  if (root.next && typeof root.next === 'object') {
    const found = findNode(root.next as JsonObject, nodeId);
    if (found) return found;
  }
  for (const branch of asArray(root.branches)) {
    const found = findNode(asObject(branch).next as JsonObject, nodeId);
    if (found) return found;
  }
  return null;
}

function updateNode(
  node: JsonObject,
  nodeId: string,
  updater: (current: JsonObject) => JsonObject,
): JsonObject {
  if (node.id === nodeId) return updater(node);
  const next = node.next && typeof node.next === 'object' ? (node.next as JsonObject) : undefined;
  const branches = asArray(node.branches).map((branch) => {
    const item = asObject(branch);
    if (item.next && typeof item.next === 'object') {
      item.next = updateNode(item.next as JsonObject, nodeId, updater);
    }
    return item;
  });
  return {
    ...node,
    ...(next ? { next: updateNode(next, nodeId, updater) } : {}),
    ...(branches.length > 0 ? { branches } : {}),
  };
}

function removeNode(node: JsonObject, nodeId: string): JsonObject {
  if (node.next && typeof node.next === 'object') {
    const next = node.next as JsonObject;
    if (next.id === nodeId) {
      const replacement = next.next;
      const copy = { ...node };
      if (replacement) copy.next = replacement;
      else delete copy.next;
      return copy;
    }
    node.next = removeNode(next, nodeId);
  }
  const branches = asArray(node.branches).map((branch) => {
    const item = asObject(branch);
    if (item.next && typeof item.next === 'object') {
      const child = item.next as JsonObject;
      if (child.id === nodeId) {
        if (child.next) item.next = child.next;
        else delete item.next;
      } else {
        item.next = removeNode(child, nodeId);
      }
    }
    return item;
  });
  return { ...node, ...(branches.length > 0 ? { branches } : {}) };
}

function requireNode(def: JsonObject, nodeId: string): JsonObject {
  const node = findNode(asObject(def.root), nodeId);
  if (!node) fail(`流程节点不存在：${nodeId}`);
  return node;
}

/** 变更集原子操作执行器；所有写操作在租户事务内完成，并生成可再次提交的反向操作。 */
@Injectable()
export class ConfigExecutor {
  constructor(@Inject(AesGcmService) private readonly aes: AesGcmService) {}

  async apply(
    tx: ConfigTransaction,
    input: { tenantId: string; actorId: string; ops: readonly AtomicOp[]; version: number },
  ): Promise<{ inverseOps: AtomicOp[] }> {
    const inverseOps: AtomicOp[] = [];
    for (const op of input.ops) {
      const inverses = await this.execute(tx, input.tenantId, op, input.actorId);
      inverseOps.push(...inverses);
    }
    return { inverseOps };
  }

  private async execute(
    tx: ConfigTransaction,
    tenantId: string,
    op: AtomicOp,
    actorId: string,
  ): Promise<AtomicOp[]> {
    switch (op.op) {
      case 'org.type.upsert': {
        const rows = await tx
          .select()
          .from(orgUnitTypes)
          .where(and(eq(orgUnitTypes.tenantId, tenantId), eq(orgUnitTypes.code, op.code)))
          .limit(1);
        const old = rows[0];
        if (old) {
          await tx
            .update(orgUnitTypes)
            .set({
              name: op.name,
              allowedParents: op.allowedParents ?? old.allowedParents,
              icon: op.icon ?? old.icon,
            })
            .where(and(eq(orgUnitTypes.tenantId, tenantId), eq(orgUnitTypes.id, old.id)));
          return [
            {
              op: 'org.type.upsert',
              code: old.code,
              name: old.name,
              allowedParents: old.allowedParents,
              icon: old.icon ?? undefined,
            },
          ];
        }
        await tx.insert(orgUnitTypes).values({
          tenantId,
          code: op.code,
          name: op.name,
          allowedParents: op.allowedParents ?? [],
          icon: op.icon ?? null,
          sort: 100,
        });
        return [];
      }

      case 'org.unit.create': {
        const existingOrg = await findOrgByCode(tx, tenantId, op.code);
        if (existingOrg) {
          if (existingOrg.status === 'active') return [];
          fail(`组织编码已存在且已归档：${op.code}`);
        }
        const typeRows = await tx
          .select()
          .from(orgUnitTypes)
          .where(and(eq(orgUnitTypes.tenantId, tenantId), eq(orgUnitTypes.code, op.typeCode)))
          .limit(1);
        if (!typeRows[0]) fail(`组织类型不存在：${op.typeCode}`);
        const parent = op.parentCode ? await findOrgByCode(tx, tenantId, op.parentCode) : null;
        if (op.parentCode && !parent) fail(`上级组织不存在：${op.parentCode}`);
        if (parent && typeRows[0].allowedParents.length > 0) {
          const parentType = await tx
            .select({ code: orgUnitTypes.code })
            .from(orgUnitTypes)
            .where(and(eq(orgUnitTypes.tenantId, tenantId), eq(orgUnitTypes.code, parent.typeCode)))
            .limit(1);
          if (parentType[0] && !typeRows[0].allowedParents.includes(parentType[0].code)) {
            fail(`组织类型 ${op.typeCode} 不允许挂在 ${parentType[0].code} 下`);
          }
        }
        const id = randomUUID();
        await tx.insert(orgUnits).values({
          id,
          tenantId,
          parentId: parent?.id ?? null,
          typeCode: op.typeCode,
          name: op.name,
          code: op.code,
          leaderId: op.leaderId ?? null,
          path: buildOrgPath(parent?.path ?? null, id),
          depth: parent ? parent.depth + 1 : 0,
          sort: op.sort ?? 0,
        });
        return [{ op: 'org.unit.archive', code: op.code }];
      }

      case 'org.unit.update': {
        const unit = await findOrgByCode(tx, tenantId, op.code);
        if (!unit) fail(`组织不存在：${op.code}`);
        await tx
          .update(orgUnits)
          .set({
            ...(op.patch.name !== undefined ? { name: op.patch.name } : {}),
            ...(op.patch.leaderId !== undefined ? { leaderId: op.patch.leaderId } : {}),
            ...(op.patch.sort !== undefined ? { sort: op.patch.sort } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, unit.id)));
        return [
          {
            op: 'org.unit.update',
            code: unit.code,
            patch: {
              name: unit.name,
              leaderId: unit.leaderId,
              sort: unit.sort,
            },
          },
        ];
      }

      case 'org.unit.move': {
        const unit = await findOrgByCode(tx, tenantId, op.code);
        if (!unit) fail(`组织不存在：${op.code}`);
        const newParent = op.newParentCode
          ? await findOrgByCode(tx, tenantId, op.newParentCode)
          : null;
        if (op.newParentCode && !newParent) fail(`目标上级组织不存在：${op.newParentCode}`);
        if (newParent && isDescendantPath(unit.path, newParent.path)) {
          throw new AppException(ERROR_CODES.ORG_CYCLE_DETECTED, '不能移动到自身或子节点下', 400);
        }
        const oldParent = unit.parentId
          ? await tx
              .select({ code: orgUnits.code })
              .from(orgUnits)
              .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, unit.parentId)))
              .limit(1)
          : [];
        const newPrefix = newParent
          ? `${newParent.path}.${orgPathSegment(unit.id)}`
          : orgPathSegment(unit.id);
        const depthDelta = (newParent ? newParent.depth + 1 : 0) - unit.depth;
        await tx.execute(sql`
          update ${orgUnits}
          set path = ${newPrefix}::ltree || subpath(${orgUnits.path}, nlevel(${unit.path}::ltree)),
              depth = ${orgUnits.depth} + ${depthDelta},
              updated_at = now()
          where ${orgUnits.tenantId} = ${tenantId}
            and ${orgUnits.path} <@ ${unit.path}::ltree
        `);
        await tx
          .update(orgUnits)
          .set({ parentId: newParent?.id ?? null, updatedAt: new Date() })
          .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, unit.id)));
        return [
          {
            op: 'org.unit.move',
            code: unit.code,
            newParentCode: oldParent[0]?.code ?? null,
          },
        ];
      }

      case 'org.unit.archive': {
        const unit = await findOrgByCode(tx, tenantId, op.code);
        if (!unit) fail(`组织不存在：${op.code}`);
        const childRows = await tx
          .select({ id: orgUnits.id })
          .from(orgUnits)
          .where(
            and(
              eq(orgUnits.tenantId, tenantId),
              eq(orgUnits.parentId, unit.id),
              eq(orgUnits.status, 'active'),
            ),
          )
          .limit(1);
        if (childRows.length > 0) {
          throw new AppException(
            ERROR_CODES.ORG_HAS_ACTIVE_CHILDREN,
            '存在活跃子组织，不能归档',
            400,
          );
        }
        const employmentRows = await tx
          .select({ id: employments.id })
          .from(employments)
          .where(
            and(
              eq(employments.tenantId, tenantId),
              eq(employments.orgUnitId, unit.id),
              isNull(employments.endAt),
            ),
          )
          .limit(1);
        if (employmentRows.length > 0) {
          throw new AppException(
            ERROR_CODES.ORG_HAS_ACTIVE_CHILDREN,
            '存在在职任职，不能归档',
            400,
          );
        }
        await tx
          .update(orgUnits)
          .set({ status: 'archived', updatedAt: new Date() })
          .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, unit.id)));
        return [];
      }

      case 'position.upsert': {
        const rows = await tx
          .select()
          .from(positions)
          .where(and(eq(positions.tenantId, tenantId), eq(positions.code, op.code)))
          .limit(1);
        const old = rows[0];
        if (op.gradeCode) {
          const grade = await tx
            .select({ id: jobGrades.id })
            .from(jobGrades)
            .where(and(eq(jobGrades.tenantId, tenantId), eq(jobGrades.code, op.gradeCode)))
            .limit(1);
          if (!grade[0]) fail(`职级不存在：${op.gradeCode}`);
        }
        if (old) {
          await tx
            .update(positions)
            .set({
              name: op.name,
              gradeCode: op.gradeCode ?? old.gradeCode,
              description: op.description ?? old.description,
            })
            .where(and(eq(positions.tenantId, tenantId), eq(positions.id, old.id)));
          return [
            {
              op: 'position.upsert',
              code: old.code,
              name: old.name,
              gradeCode: old.gradeCode ?? undefined,
              description: old.description ?? undefined,
            },
          ];
        }
        await tx.insert(positions).values({
          tenantId,
          code: op.code,
          name: op.name,
          gradeCode: op.gradeCode ?? null,
          description: op.description ?? null,
        });
        return [];
      }

      case 'grade.upsert': {
        const rows = await tx
          .select()
          .from(jobGrades)
          .where(and(eq(jobGrades.tenantId, tenantId), eq(jobGrades.code, op.code)))
          .limit(1);
        const old = rows[0];
        if (old) {
          await tx
            .update(jobGrades)
            .set({ name: op.name, level: op.level })
            .where(and(eq(jobGrades.tenantId, tenantId), eq(jobGrades.id, old.id)));
          return [{ op: 'grade.upsert', code: old.code, name: old.name, level: old.level }];
        }
        await tx.insert(jobGrades).values({
          tenantId,
          code: op.code,
          name: op.name,
          level: op.level,
        });
        return [];
      }

      case 'role.create': {
        if (await findRoleByCode(tx, tenantId, op.code)) fail(`角色编码已存在：${op.code}`);
        await tx.insert(roles).values({
          tenantId,
          code: op.code,
          name: op.name,
          description: op.description ?? null,
          isBuiltin: false,
          isConfigAdmin: op.isConfigAdmin ?? false,
        });
        return [{ op: 'role.archive', code: op.code }];
      }

      case 'role.update': {
        const role = await findRoleByCode(tx, tenantId, op.code);
        if (!role) fail(`角色不存在：${op.code}`);
        await tx
          .update(roles)
          .set({
            ...(op.patch.name !== undefined ? { name: op.patch.name } : {}),
            ...(op.patch.description !== undefined ? { description: op.patch.description } : {}),
            ...(op.patch.isConfigAdmin !== undefined
              ? { isConfigAdmin: op.patch.isConfigAdmin }
              : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(roles.tenantId, tenantId), eq(roles.id, role.id)));
        return [
          {
            op: 'role.update',
            code: role.code,
            patch: {
              name: role.name,
              description: role.description ?? undefined,
              isConfigAdmin: role.isConfigAdmin,
            },
          },
        ];
      }

      case 'role.archive': {
        if (op.code === 'super_admin') fail('super_admin 角色不可归档');
        const role = await findRoleByCode(tx, tenantId, op.code);
        if (!role) fail(`角色不存在：${op.code}`);
        const assignmentRows = await tx
          .select({ id: roleAssignments.id })
          .from(roleAssignments)
          .where(and(eq(roleAssignments.tenantId, tenantId), eq(roleAssignments.roleId, role.id)))
          .limit(1);
        if (assignmentRows.length > 0) {
          fail('角色仍被授予成员，请先移除成员授予');
        }
        await tx
          .update(roles)
          .set({ status: 'archived', updatedAt: new Date() })
          .where(and(eq(roles.tenantId, tenantId), eq(roles.id, role.id)));
        return [];
      }

      case 'role.perm.set': {
        const role = await findRoleByCode(tx, tenantId, op.roleCode);
        if (!role) fail(`角色不存在：${op.roleCode}`);
        const current = await tx
          .select({ code: rolePermissions.permCode })
          .from(rolePermissions)
          .where(and(eq(rolePermissions.tenantId, tenantId), eq(rolePermissions.roleId, role.id)));
        const currentSet = new Set(current.map((row) => row.code));
        const grant = [...new Set(op.grant ?? [])];
        const revoke = [...new Set(op.revoke ?? [])];
        if (revoke.length > 0) {
          await tx
            .delete(rolePermissions)
            .where(
              and(
                eq(rolePermissions.tenantId, tenantId),
                eq(rolePermissions.roleId, role.id),
                inArray(rolePermissions.permCode, revoke),
              ),
            );
        }
        if (grant.length > 0) {
          await tx
            .insert(rolePermissions)
            .values(grant.map((permCode) => ({ tenantId, roleId: role.id, permCode })))
            .onConflictDoNothing();
        }
        return [
          {
            op: 'role.perm.set',
            roleCode: role.code,
            grant: revoke.filter((code) => currentSet.has(code)),
            revoke: grant.filter((code) => !currentSet.has(code)),
          },
        ];
      }

      case 'role.data_scope.set': {
        const role = await findRoleByCode(tx, tenantId, op.roleCode);
        if (!role) fail(`角色不存在：${op.roleCode}`);
        const orgCodes = op.orgUnitCodes ?? [];
        const orgRows =
          orgCodes.length === 0
            ? []
            : await tx
                .select({ id: orgUnits.id, code: orgUnits.code })
                .from(orgUnits)
                .where(and(eq(orgUnits.tenantId, tenantId), inArray(orgUnits.code, orgCodes)));
        if (orgRows.length !== orgCodes.length) {
          const found = new Set(orgRows.map((row) => row.code));
          fail(`数据范围组织不存在：${orgCodes.filter((code) => !found.has(code)).join(', ')}`);
        }
        const oldRows = await tx
          .select()
          .from(roleDataScopes)
          .where(
            and(
              eq(roleDataScopes.tenantId, tenantId),
              eq(roleDataScopes.roleId, role.id),
              eq(roleDataScopes.objectCode, op.objectCode),
            ),
          )
          .limit(1);
        await tx
          .insert(roleDataScopes)
          .values({
            tenantId,
            roleId: role.id,
            objectCode: op.objectCode,
            scopeType: op.scopeType,
            orgUnitIds: orgRows.map((row) => row.id),
            conditionAst: op.conditionAst ?? null,
          })
          .onConflictDoUpdate({
            target: [roleDataScopes.roleId, roleDataScopes.objectCode],
            set: {
              scopeType: op.scopeType,
              orgUnitIds: orgRows.map((row) => row.id),
              conditionAst: op.conditionAst ?? null,
            },
          });
        const old = oldRows[0];
        if (!old) return [];
        const oldOrgCodes =
          old.orgUnitIds.length === 0
            ? []
            : (
                await tx
                  .select({ code: orgUnits.code })
                  .from(orgUnits)
                  .where(and(eq(orgUnits.tenantId, tenantId), inArray(orgUnits.id, old.orgUnitIds)))
              ).map((row) => row.code);
        return [
          {
            op: 'role.data_scope.set',
            roleCode: role.code,
            objectCode: old.objectCode,
            scopeType: old.scopeType as 'self',
            orgUnitCodes: oldOrgCodes,
            conditionAst: asObject(old.conditionAst) as Record<string, unknown>,
          },
        ];
      }

      case 'role.field_perm.set': {
        const role = await findRoleByCode(tx, tenantId, op.roleCode);
        if (!role) fail(`角色不存在：${op.roleCode}`);
        const oldRows = await tx
          .select()
          .from(roleFieldPerms)
          .where(
            and(
              eq(roleFieldPerms.tenantId, tenantId),
              eq(roleFieldPerms.roleId, role.id),
              eq(roleFieldPerms.objectCode, op.objectCode),
              eq(roleFieldPerms.fieldCode, op.fieldCode),
            ),
          )
          .limit(1);
        await tx
          .insert(roleFieldPerms)
          .values({
            tenantId,
            roleId: role.id,
            objectCode: op.objectCode,
            fieldCode: op.fieldCode,
            access: op.access,
          })
          .onConflictDoUpdate({
            target: [roleFieldPerms.roleId, roleFieldPerms.objectCode, roleFieldPerms.fieldCode],
            set: { access: op.access },
          });
        const old = oldRows[0];
        return old
          ? [
              {
                op: 'role.field_perm.set',
                roleCode: role.code,
                objectCode: old.objectCode,
                fieldCode: old.fieldCode,
                access: old.access as 'hidden',
              },
            ]
          : [];
      }

      case 'object.create': {
        const schema = asObject(op.schema);
        const fields = getFields(schema);
        const codes = new Set<string>();
        for (const field of fields) {
          const code = typeof field.code === 'string' ? field.code : '';
          if (!code) fail('对象字段缺少编码');
          if (codes.has(code)) fail(`对象字段编码重复：${code}`);
          codes.add(code);
        }
        const existing = await findObjectByCode(tx, tenantId, op.code);
        if (existing) {
          if (existing.status !== 'archived') fail(`业务对象编码已存在：${op.code}`);
          await tx
            .update(objectDefs)
            .set({
              name: op.name,
              groupName: op.groupName ?? '默认分组',
              icon: op.icon ?? null,
              schemaJson: schema,
              flowCode: op.flowCode ?? null,
              isPlugin: op.isPlugin ?? false,
              pluginCode: op.pluginCode ?? null,
              status: 'active',
              updatedAt: new Date(),
            })
            .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, existing.id)));
          return [{ op: 'object.archive', code: op.code }];
        }
        await tx.insert(objectDefs).values({
          tenantId,
          code: op.code,
          name: op.name,
          groupName: op.groupName ?? '默认分组',
          icon: op.icon ?? null,
          schemaJson: schema,
          flowCode: op.flowCode ?? null,
          isPlugin: op.isPlugin ?? false,
          pluginCode: op.pluginCode ?? null,
        });
        return [{ op: 'object.archive', code: op.code }];
      }

      case 'object.update': {
        const object = await findObjectByCode(tx, tenantId, op.code);
        if (!object) fail(`业务对象不存在：${op.code}`);
        const patch = op.patch;
        const schema = getObjectSchema(object);
        for (const key of ['titleTemplate', 'primaryField', 'serialRule', 'indexes']) {
          if (key in patch) schema[key] = patch[key];
        }
        const nextSchema = 'schema' in patch ? asObject(patch.schema) : schema;
        const next: Partial<typeof objectDefs.$inferInsert> = {
          schemaJson: nextSchema,
          updatedAt: new Date(),
        };
        if (typeof patch.name === 'string') next.name = patch.name;
        if (typeof patch.groupName === 'string') next.groupName = patch.groupName;
        if (typeof patch.icon === 'string' || patch.icon === null) next.icon = patch.icon;
        if (typeof patch.flowCode === 'string' || patch.flowCode === null)
          next.flowCode = patch.flowCode;
        await tx
          .update(objectDefs)
          .set(next)
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, object.id)));
        return [
          {
            op: 'object.update',
            code: object.code,
            patch: {
              name: object.name,
              groupName: object.groupName,
              icon: object.icon ?? undefined,
              titleTemplate: schema.titleTemplate,
              serialRule: schema.serialRule,
              indexes: schema.indexes,
              flowCode: object.flowCode ?? undefined,
            },
          },
        ];
      }

      case 'object.archive': {
        const object = await findObjectByCode(tx, tenantId, op.code);
        if (!object) fail(`业务对象不存在：${op.code}`);
        const flowRows = await tx
          .select({ id: flowDefs.id })
          .from(flowDefs)
          .where(
            and(
              eq(flowDefs.tenantId, tenantId),
              eq(flowDefs.objectCode, op.code),
              eq(flowDefs.status, 'published'),
            ),
          )
          .limit(1);
        if (flowRows.length > 0) fail('业务对象仍有关联的已发布流程，不能归档');
        await tx
          .update(objectDefs)
          .set({ status: 'archived', updatedAt: new Date() })
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, object.id)));
        return [];
      }

      case 'field.add': {
        const object = await findObjectByCode(tx, tenantId, op.objectCode);
        if (!object) fail(`业务对象不存在：${op.objectCode}`);
        const schema = getObjectSchema(object);
        const fields = getFields(schema);
        if (fields.some((field) => field.code === op.field.code)) {
          fail(`字段编码已存在：${op.field.code}`);
        }
        const index = op.afterFieldCode
          ? fields.findIndex((field) => field.code === op.afterFieldCode) + 1
          : fields.length;
        if (op.afterFieldCode && index === 0) fail(`插入位置字段不存在：${op.afterFieldCode}`);
        const nextField = { ...op.field, status: 'active' };
        fields.splice(index, 0, nextField);
        schema.fields = fields;
        await tx
          .update(objectDefs)
          .set({ schemaJson: schema, updatedAt: new Date() })
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, object.id)));
        return [{ op: 'field.hide', objectCode: op.objectCode, fieldCode: op.field.code }];
      }

      case 'field.update': {
        const object = await findObjectByCode(tx, tenantId, op.objectCode);
        if (!object) fail(`业务对象不存在：${op.objectCode}`);
        const schema = getObjectSchema(object);
        const fields = getFields(schema);
        const index = fields.findIndex((field) => field.code === op.fieldCode);
        if (index < 0) fail(`字段不存在：${op.objectCode}.${op.fieldCode}`);
        const currentField = fields[index];
        if (!currentField) fail(`字段不存在：${op.objectCode}.${op.fieldCode}`);
        const old = structuredClone(currentField);
        fields[index] = { ...currentField, ...op.patch };
        schema.fields = fields;
        await tx
          .update(objectDefs)
          .set({ schemaJson: schema, updatedAt: new Date() })
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, object.id)));
        return [
          {
            op: 'field.update',
            objectCode: op.objectCode,
            fieldCode: op.fieldCode,
            patch: old,
          },
        ];
      }

      case 'field.hide':
      case 'field.restore': {
        const object = await findObjectByCode(tx, tenantId, op.objectCode);
        if (!object) fail(`业务对象不存在：${op.objectCode}`);
        const schema = getObjectSchema(object);
        const fields = getFields(schema);
        const field = fields.find((item) => item.code === op.fieldCode);
        if (!field) fail(`字段不存在：${op.objectCode}.${op.fieldCode}`);
        field.status = op.op === 'field.hide' ? 'hidden' : 'active';
        schema.fields = fields;
        await tx
          .update(objectDefs)
          .set({ schemaJson: schema, updatedAt: new Date() })
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, object.id)));
        return [
          {
            op: op.op === 'field.hide' ? 'field.restore' : 'field.hide',
            objectCode: op.objectCode,
            fieldCode: op.fieldCode,
          },
        ];
      }

      case 'subtable.upsert': {
        const object = await findObjectByCode(tx, tenantId, op.objectCode);
        if (!object) fail(`业务对象不存在：${op.objectCode}`);
        const schema = getObjectSchema(object);
        const subtables = getSubtables(schema);
        const subtable = asObject(op.subtable);
        const index = subtables.findIndex((item) => item.code === subtable.code);
        const currentSubtable = index >= 0 ? subtables[index] : undefined;
        const old = currentSubtable ? structuredClone(currentSubtable) : null;
        if (index >= 0) subtables[index] = subtable;
        else subtables.push(subtable);
        schema.subtables = subtables;
        await tx
          .update(objectDefs)
          .set({ schemaJson: schema, updatedAt: new Date() })
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, object.id)));
        return old
          ? [
              {
                op: 'subtable.upsert',
                objectCode: op.objectCode,
                subtable: old,
              } as unknown as AtomicOp,
            ]
          : [];
      }

      case 'layout.update': {
        const object = await findObjectByCode(tx, tenantId, op.objectCode);
        if (!object) fail(`业务对象不存在：${op.objectCode}`);
        const schema = getObjectSchema(object);
        const old = asObject(schema.layout);
        schema.layout = op.layout;
        await tx
          .update(objectDefs)
          .set({ schemaJson: schema, updatedAt: new Date() })
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, object.id)));
        return [{ op: 'layout.update', objectCode: op.objectCode, layout: old }];
      }

      case 'rule.upsert':
      case 'rule.remove': {
        const object = await findObjectByCode(tx, tenantId, op.objectCode);
        if (!object) fail(`业务对象不存在：${op.objectCode}`);
        const schema = getObjectSchema(object);
        const rules = asArray(schema.rules).map(asObject);
        const ruleId = op.op === 'rule.upsert' ? String(op.rule.id) : op.ruleId;
        const index = rules.findIndex((rule) => rule.id === ruleId);
        const currentRule = index >= 0 ? rules[index] : undefined;
        const old = currentRule ? structuredClone(currentRule) : null;
        if (op.op === 'rule.upsert') {
          const rule = asObject(op.rule);
          if (index >= 0) rules[index] = rule;
          else rules.push(rule);
        } else if (index >= 0) {
          rules.splice(index, 1);
        }
        schema.rules = rules;
        await tx
          .update(objectDefs)
          .set({ schemaJson: schema, updatedAt: new Date() })
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, object.id)));
        if (old)
          return [
            { op: 'rule.upsert', objectCode: op.objectCode, rule: old } as unknown as AtomicOp,
          ];
        return op.op === 'rule.upsert'
          ? [{ op: 'rule.remove', objectCode: op.objectCode, ruleId }]
          : [];
      }

      case 'state_machine.set': {
        const object = await findObjectByCode(tx, tenantId, op.objectCode);
        if (!object) fail(`业务对象不存在：${op.objectCode}`);
        const schema = getObjectSchema(object);
        const old = asObject(schema.stateMachine);
        schema.stateMachine = op.stateMachine;
        await tx
          .update(objectDefs)
          .set({ schemaJson: schema, updatedAt: new Date() })
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, object.id)));
        return [{ op: 'state_machine.set', objectCode: op.objectCode, stateMachine: old }];
      }

      case 'view.upsert': {
        const rows = await tx
          .select()
          .from(objectViews)
          .where(
            and(
              eq(objectViews.tenantId, tenantId),
              eq(objectViews.objectCode, op.objectCode),
              eq(objectViews.code, op.view.code),
            ),
          )
          .limit(1);
        const old = rows[0];
        await tx
          .insert(objectViews)
          .values({
            tenantId,
            objectCode: op.objectCode,
            code: op.view.code,
            name: op.view.name,
            isPublic: true,
            configJson: asObject(op.view),
          })
          .onConflictDoUpdate({
            target: [objectViews.tenantId, objectViews.objectCode, objectViews.code],
            set: { name: op.view.name, configJson: asObject(op.view) },
          });
        return old
          ? [
              {
                op: 'view.upsert',
                objectCode: old.objectCode,
                view: { ...asObject(old.configJson), code: old.code, name: old.name },
              },
            ]
          : [{ op: 'view.remove', objectCode: op.objectCode, viewCode: op.view.code }];
      }

      case 'view.remove': {
        const rows = await tx
          .select()
          .from(objectViews)
          .where(
            and(
              eq(objectViews.tenantId, tenantId),
              eq(objectViews.objectCode, op.objectCode),
              eq(objectViews.code, op.viewCode),
            ),
          )
          .limit(1);
        const old = rows[0];
        if (!old) fail(`视图不存在：${op.viewCode}`);
        await tx
          .delete(objectViews)
          .where(and(eq(objectViews.tenantId, tenantId), eq(objectViews.id, old.id)));
        return [
          {
            op: 'view.upsert',
            objectCode: old.objectCode,
            view: { ...asObject(old.configJson), code: old.code, name: old.name },
          },
        ];
      }

      case 'print_template.upsert':
      case 'print_template.remove': {
        const object = await findObjectByCode(tx, tenantId, op.objectCode);
        if (!object) fail(`业务对象不存在：${op.objectCode}`);
        const schema = getObjectSchema(object);
        const templates = asArray(schema.printTemplates).map(asObject);
        const templateCode = op.op === 'print_template.upsert' ? op.template.code : op.templateCode;
        const index = templates.findIndex((item) => item.code === templateCode);
        const currentTemplate = index >= 0 ? templates[index] : undefined;
        const old = currentTemplate ? structuredClone(currentTemplate) : null;
        if (op.op === 'print_template.upsert') {
          const template = asObject(op.template);
          if (index >= 0) templates[index] = template;
          else templates.push(template);
        } else if (index >= 0) {
          templates.splice(index, 1);
        } else {
          fail(`打印模板不存在：${templateCode}`);
        }
        schema.printTemplates = templates;
        await tx
          .update(objectDefs)
          .set({ schemaJson: schema, updatedAt: new Date() })
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.id, object.id)));
        if (old)
          return [
            {
              op: 'print_template.upsert',
              objectCode: op.objectCode,
              template: old,
            } as unknown as AtomicOp,
          ];
        return op.op === 'print_template.upsert'
          ? [{ op: 'print_template.remove', objectCode: op.objectCode, templateCode }]
          : [];
      }

      case 'flow.upsert': {
        if (!asObject(op.definition.root)) fail('流程定义缺少 root');
        const current = await findFlowByCode(tx, tenantId, op.code);
        const version = (current?.version ?? 0) + 1;
        await tx
          .update(flowDefs)
          .set({ status: 'archived' })
          .where(and(eq(flowDefs.tenantId, tenantId), eq(flowDefs.code, op.code)));
        await tx.insert(flowDefs).values({
          tenantId,
          code: op.code,
          name: op.name,
          objectCode: op.objectCode,
          version,
          definitionJson: op.definition as JsonObject,
          status: 'published',
        });
        return current
          ? [
              {
                op: 'flow.upsert',
                code: current.code,
                name: current.name,
                objectCode: current.objectCode,
                definition: getFlowDefinition(current) as { root: Record<string, unknown> },
              },
            ]
          : [];
      }

      case 'flow.node.add':
      case 'flow.node.update':
      case 'flow.node.remove':
      case 'flow.branch.set':
      case 'flow.settings.update': {
        const current = await findFlowByCode(tx, tenantId, op.flowCode);
        if (!current) fail(`流程不存在：${op.flowCode}`);
        const definition = structuredClone(getFlowDefinition(current));
        if (op.op === 'flow.node.add') {
          const after = requireNode(definition, op.afterNodeId);
          const node = structuredClone(asObject(op.node));
          node.next = after.next;
          after.next = node;
        } else if (op.op === 'flow.node.update') {
          requireNode(definition, op.nodeId);
          definition.root = updateNode(asObject(definition.root), op.nodeId, (node) => ({
            ...node,
            ...op.patch,
          }));
        } else if (op.op === 'flow.node.remove') {
          requireNode(definition, op.nodeId);
          definition.root = removeNode(asObject(definition.root), op.nodeId);
        } else if (op.op === 'flow.branch.set') {
          const gateway = op.gatewayId
            ? requireNode(definition, op.gatewayId)
            : asObject(requireNode(definition, op.afterNodeId ?? '').next);
          if (!gateway || !Array.isArray(gateway.branches)) fail('目标节点不是分支网关');
          gateway.branches = op.branches;
          if (op.gatewayId) {
            definition.root = updateNode(asObject(definition.root), op.gatewayId, () => gateway);
          }
        } else {
          definition.settings = { ...asObject(definition.settings), ...op.patch };
        }
        const version = current.version + 1;
        await tx
          .update(flowDefs)
          .set({ status: 'archived' })
          .where(and(eq(flowDefs.tenantId, tenantId), eq(flowDefs.code, op.flowCode)));
        await tx.insert(flowDefs).values({
          tenantId,
          code: current.code,
          name: current.name,
          objectCode: current.objectCode,
          version,
          definitionJson: definition,
          status: 'published',
        });
        return [
          {
            op: 'flow.upsert',
            code: current.code,
            name: current.name,
            objectCode: current.objectCode,
            definition: getFlowDefinition(current) as { root: Record<string, unknown> },
          },
        ];
      }

      case 'flow.archive': {
        const current = await findFlowByCode(tx, tenantId, op.code);
        if (!current) fail(`流程不存在：${op.code}`);
        await tx
          .update(flowDefs)
          .set({ status: 'archived' })
          .where(and(eq(flowDefs.tenantId, tenantId), eq(flowDefs.code, op.code)));
        return [
          {
            op: 'flow.upsert',
            code: current.code,
            name: current.name,
            objectCode: current.objectCode,
            definition: getFlowDefinition(current) as { root: Record<string, unknown> },
          },
        ];
      }

      case 'automation.upsert': {
        const rows = await tx
          .select()
          .from(automations)
          .where(and(eq(automations.tenantId, tenantId), eq(automations.code, op.code)))
          .limit(1);
        const old = rows[0];
        await tx
          .insert(automations)
          .values({
            tenantId,
            code: op.code,
            name: op.name,
            triggerType: op.triggerType,
            triggerConfig: op.triggerConfig,
            conditionAst: op.conditionAst ?? null,
            actionsJson: op.actions,
            enabled: op.enabled,
          })
          .onConflictDoUpdate({
            target: [automations.tenantId, automations.code],
            set: {
              name: op.name,
              triggerType: op.triggerType,
              triggerConfig: op.triggerConfig,
              conditionAst: op.conditionAst ?? null,
              actionsJson: op.actions,
              enabled: op.enabled,
              updatedAt: new Date(),
            },
          });
        return old
          ? [
              {
                op: 'automation.upsert',
                code: old.code,
                name: old.name,
                triggerType: old.triggerType,
                triggerConfig: asObject(old.triggerConfig),
                conditionAst: asObject(old.conditionAst),
                actions: asArray(old.actionsJson).map(asObject),
                enabled: old.enabled,
              },
            ]
          : [{ op: 'automation.remove', code: op.code }];
      }

      case 'automation.toggle': {
        const rows = await tx
          .select()
          .from(automations)
          .where(and(eq(automations.tenantId, tenantId), eq(automations.code, op.code)))
          .limit(1);
        const old = rows[0];
        if (!old) fail(`自动化规则不存在：${op.code}`);
        await tx
          .update(automations)
          .set({ enabled: op.enabled, updatedAt: new Date() })
          .where(and(eq(automations.tenantId, tenantId), eq(automations.id, old.id)));
        return [{ op: 'automation.toggle', code: old.code, enabled: old.enabled }];
      }

      case 'automation.remove': {
        const rows = await tx
          .select()
          .from(automations)
          .where(and(eq(automations.tenantId, tenantId), eq(automations.code, op.code)))
          .limit(1);
        const old = rows[0];
        if (!old) fail(`自动化规则不存在：${op.code}`);
        await tx
          .delete(automations)
          .where(and(eq(automations.tenantId, tenantId), eq(automations.id, old.id)));
        return [
          {
            op: 'automation.upsert',
            code: old.code,
            name: old.name,
            triggerType: old.triggerType,
            triggerConfig: asObject(old.triggerConfig),
            conditionAst: asObject(old.conditionAst),
            actions: asArray(old.actionsJson).map(asObject),
            enabled: old.enabled,
          },
        ];
      }

      case 'dashboard.upsert': {
        const roleCodes = op.roleCodes ?? [];
        const roleRows =
          roleCodes.length === 0
            ? []
            : await tx
                .select({ id: roles.id, code: roles.code })
                .from(roles)
                .where(and(eq(roles.tenantId, tenantId), inArray(roles.code, roleCodes)));
        if (roleRows.length !== roleCodes.length) {
          const found = new Set(roleRows.map((row) => row.code));
          fail(`看板角色不存在：${roleCodes.filter((code) => !found.has(code)).join(', ')}`);
        }
        const rows = await tx
          .select()
          .from(dashboards)
          .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.code, op.code)))
          .limit(1);
        const old = rows[0];
        await tx
          .insert(dashboards)
          .values({
            tenantId,
            code: op.code,
            name: op.name,
            isScreen: op.isScreen ?? false,
            roleIds: roleRows.map((row) => row.id),
            layoutJson: op.layout,
          })
          .onConflictDoUpdate({
            target: [dashboards.tenantId, dashboards.code],
            set: {
              name: op.name,
              isScreen: op.isScreen ?? false,
              roleIds: roleRows.map((row) => row.id),
              layoutJson: op.layout,
              updatedAt: new Date(),
            },
          });
        return old
          ? [
              {
                op: 'dashboard.upsert',
                code: old.code,
                name: old.name,
                isScreen: old.isScreen,
                roleCodes,
                layout: asObject(old.layoutJson),
              },
            ]
          : [];
      }

      case 'dashboard.remove': {
        const rows = await tx
          .select()
          .from(dashboards)
          .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.code, op.code)))
          .limit(1);
        const old = rows[0];
        if (!old) fail(`看板不存在：${op.code}`);
        const roleRows =
          old.roleIds.length === 0
            ? []
            : await tx
                .select({ id: roles.id, code: roles.code })
                .from(roles)
                .where(and(eq(roles.tenantId, tenantId), inArray(roles.id, old.roleIds)));
        await tx
          .delete(dashboards)
          .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.code, op.code)));
        return [
          {
            op: 'dashboard.upsert',
            code: old.code,
            name: old.name,
            isScreen: old.isScreen,
            roleCodes: roleRows.map((row) => row.code),
            layout: asObject(old.layoutJson),
          },
        ];
      }

      case 'system.settings.update': {
        const rows = await tx
          .select()
          .from(systemSettings)
          .where(
            and(
              eq(systemSettings.tenantId, tenantId),
              eq(systemSettings.category, op.category),
              eq(systemSettings.key, op.key),
            ),
          )
          .for('update')
          .limit(1);
        const previous = rows[0]?.valueJson ?? null;
        if (op.value === null) {
          await tx
            .delete(systemSettings)
            .where(
              and(
                eq(systemSettings.tenantId, tenantId),
                eq(systemSettings.category, op.category),
                eq(systemSettings.key, op.key),
              ),
            );
        } else {
          await tx
            .insert(systemSettings)
            .values({
              tenantId,
              category: op.category,
              key: op.key,
              valueJson: op.value,
              updatedBy: null,
            })
            .onConflictDoUpdate({
              target: [systemSettings.tenantId, systemSettings.category, systemSettings.key],
              set: { valueJson: op.value, updatedAt: new Date() },
            });
        }
        return [
          {
            op: 'system.settings.update',
            category: op.category,
            key: op.key,
            value: previous === null ? null : asObject(previous),
          },
        ];
      }

      case 'plugin.enable': {
        const settings = asObject(op.settings);
        await tx
          .insert(tenantPlugins)
          .values({
            tenantId,
            code: op.code,
            name: op.name,
            version: op.version,
            settingsJson: settings,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [tenantPlugins.tenantId, tenantPlugins.code],
            set: {
              name: op.name,
              version: op.version,
              settingsJson: settings,
              updatedAt: new Date(),
            },
          });
        return [{ op: 'plugin.disable', code: op.code }];
      }

      case 'plugin.settings.update': {
        const rows = await tx
          .select()
          .from(tenantPlugins)
          .where(and(eq(tenantPlugins.tenantId, tenantId), eq(tenantPlugins.code, op.code)))
          .for('update')
          .limit(1);
        const current = rows[0];
        if (!current) fail(`插件未启用：${op.code}`);
        const previous = asObject(current.settingsJson);
        await tx
          .update(tenantPlugins)
          .set({ settingsJson: asObject(op.settings), updatedAt: new Date() })
          .where(eq(tenantPlugins.id, current.id));
        return [{ op: 'plugin.settings.update', code: op.code, settings: previous }];
      }

      case 'plugin.disable': {
        await tx
          .update(objectDefs)
          .set({ status: 'archived', updatedAt: new Date() })
          .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.pluginCode, op.code)));
        await tx
          .delete(tenantPlugins)
          .where(and(eq(tenantPlugins.tenantId, tenantId), eq(tenantPlugins.code, op.code)));
        return [];
      }

      case 'template.install':
        fail('template.install 需由模板服务展开为具体原子操作后提交');
        return [];

      case 'notify.robot.upsert': {
        const plainUrl = op.webhookUrlEnc
          ? this.aes.decrypt(op.webhookUrlEnc)
          : (op.webhookUrl ?? '');
        if (!plainUrl) fail('webhookUrl 不能为空');
        await assertOutboundUrlAllowed(plainUrl, {
          skipDns: true,
          allowHosts: parseOutboundAllowHosts(),
        });
        const rows = await tx
          .select()
          .from(notifyRobots)
          .where(and(eq(notifyRobots.tenantId, tenantId), eq(notifyRobots.code, op.code)))
          .for('update')
          .limit(1);
        const old = rows[0];
        const webhookUrlEnc =
          op.webhookUrlEnc ??
          (op.webhookUrl ? this.aes.encrypt(op.webhookUrl) : old?.webhookUrlEnc);
        if (!webhookUrlEnc) fail('webhookUrl 不能为空');
        const secretEnc =
          op.secretEnc ?? (op.secret ? this.aes.encrypt(op.secret) : (old?.secretEnc ?? null));
        const categoriesJson = op.categories ?? old?.categoriesJson ?? [];
        const nextValues = {
          name: op.name,
          channelType: op.channelType,
          webhookUrlEnc,
          secretEnc,
          categoriesJson,
          enabled: op.enabled ?? old?.enabled ?? true,
          description: op.description ?? old?.description ?? null,
          updatedAt: new Date(),
        };
        if (old) {
          await tx
            .update(notifyRobots)
            .set(nextValues)
            .where(and(eq(notifyRobots.tenantId, tenantId), eq(notifyRobots.id, old.id)));
          return [
            {
              op: 'notify.robot.upsert',
              code: old.code,
              name: old.name,
              channelType: old.channelType as 'wecom' | 'dingtalk' | 'webhook',
              webhookUrlEnc: old.webhookUrlEnc,
              ...(old.secretEnc ? { secretEnc: old.secretEnc } : {}),
              categories: old.categoriesJson as Array<'todo' | 'flow' | 'record' | 'guide' | 'system'>,
              enabled: old.enabled,
              ...(old.description ? { description: old.description } : {}),
            },
          ];
        }
        await tx.insert(notifyRobots).values({
          tenantId,
          code: op.code,
          name: op.name,
          channelType: op.channelType,
          webhookUrlEnc,
          secretEnc,
          categoriesJson,
          enabled: op.enabled ?? true,
          description: op.description ?? null,
          createdBy: actorId,
        });
        return [{ op: 'notify.robot.remove', code: op.code }];
      }

      case 'notify.robot.remove': {
        const rows = await tx
          .select()
          .from(notifyRobots)
          .where(and(eq(notifyRobots.tenantId, tenantId), eq(notifyRobots.code, op.code)))
          .for('update')
          .limit(1);
        const old = rows[0];
        if (!old) return [];
        await tx
          .delete(notifyRobots)
          .where(and(eq(notifyRobots.tenantId, tenantId), eq(notifyRobots.id, old.id)));
        return [
          {
            op: 'notify.robot.upsert',
            code: old.code,
            name: old.name,
            channelType: old.channelType as 'wecom' | 'dingtalk' | 'webhook',
            webhookUrlEnc: old.webhookUrlEnc,
            ...(old.secretEnc ? { secretEnc: old.secretEnc } : {}),
            categories: old.categoriesJson as Array<'todo' | 'flow' | 'record' | 'guide' | 'system'>,
            enabled: old.enabled,
            ...(old.description ? { description: old.description } : {}),
          },
        ];
      }

      case 'mcp.server.upsert': {
        // 事务内仅做字面量与主机名快速校验（完整 DNS 校验已在 ConfigService.applyChangeset 事务外完成，避免持锁阻塞）。
        await assertOutboundUrlAllowed(op.url, {
          skipDns: true,
          allowHosts: parseOutboundAllowHosts(),
        });
        const rows = await tx
          .select()
          .from(mcpServers)
          .where(and(eq(mcpServers.tenantId, tenantId), eq(mcpServers.code, op.code)))
          .for('update')
          .limit(1);
        const old = rows[0];
        const authType = op.authType ?? old?.authType ?? 'none';
        const providedEnc = op.authTokenEnc
          ? op.authTokenEnc
          : op.authToken
            ? this.aes.encrypt(op.authToken)
            : null;
        const canReuseOldToken = Boolean(old && old.authType === authType && old.authTokenEnc);
        let authTokenEnc: string | null = null;
        if (authType === 'none') {
          authTokenEnc = null;
        } else if (authType === 'bearer') {
          authTokenEnc = providedEnc ?? (canReuseOldToken ? (old?.authTokenEnc ?? null) : null);
          if (!authTokenEnc) {
            fail('Bearer 认证必须提供 authToken');
          }
        } else if (authType === 'header') {
          if (!op.authHeaderName && !(old?.authType === 'header' && old.authHeaderName)) {
            fail('Header 认证必须提供 authHeaderName');
          }
          authTokenEnc = providedEnc ?? (canReuseOldToken ? (old?.authTokenEnc ?? null) : null);
        }
        const authHeaderName =
          authType === 'header' ? (op.authHeaderName ?? old?.authHeaderName ?? null) : null;
        if (old) {
          await tx
            .update(mcpServers)
            .set({
              name: op.name,
              url: op.url,
              transport: op.transport ?? old.transport,
              authType,
              authTokenEnc,
              authHeaderName,
              enabled: op.enabled ?? old.enabled,
              timeoutMs: op.timeoutMs ?? old.timeoutMs,
              toolPrefix: op.toolPrefix ?? old.toolPrefix,
              updatedAt: new Date(),
            })
            .where(and(eq(mcpServers.tenantId, tenantId), eq(mcpServers.id, old.id)));
          return [
            {
              op: 'mcp.server.upsert',
              code: old.code,
              name: old.name,
              url: old.url,
              transport: 'streamable_http',
              authType: old.authType as 'none' | 'bearer' | 'header',
              ...(old.authTokenEnc ? { authTokenEnc: old.authTokenEnc } : {}),
              ...(old.authHeaderName ? { authHeaderName: old.authHeaderName } : {}),
              enabled: old.enabled,
              timeoutMs: old.timeoutMs,
              ...(old.toolPrefix ? { toolPrefix: old.toolPrefix } : {}),
            },
          ];
        }
        await tx.insert(mcpServers).values({
          tenantId,
          code: op.code,
          name: op.name,
          url: op.url,
          transport: op.transport ?? 'streamable_http',
          authType,
          authTokenEnc,
          authHeaderName,
          enabled: op.enabled ?? true,
          timeoutMs: op.timeoutMs ?? 15000,
          toolPrefix: op.toolPrefix ?? null,
        });
        return [{ op: 'mcp.server.remove', code: op.code }];
      }

      case 'mcp.server.remove': {
        const rows = await tx
          .select()
          .from(mcpServers)
          .where(and(eq(mcpServers.tenantId, tenantId), eq(mcpServers.code, op.code)))
          .for('update')
          .limit(1);
        const old = rows[0];
        if (!old) return [];
        await tx
          .delete(mcpServers)
          .where(and(eq(mcpServers.tenantId, tenantId), eq(mcpServers.id, old.id)));
        return [
          {
            op: 'mcp.server.upsert',
            code: old.code,
            name: old.name,
            url: old.url,
            transport: 'streamable_http',
            authType: old.authType as 'none' | 'bearer' | 'header',
            ...(old.authTokenEnc ? { authTokenEnc: old.authTokenEnc } : {}),
            ...(old.authHeaderName ? { authHeaderName: old.authHeaderName } : {}),
            enabled: old.enabled,
            timeoutMs: old.timeoutMs,
            ...(old.toolPrefix ? { toolPrefix: old.toolPrefix } : {}),
          },
        ];
      }

      case 'public_form.upsert': {
        const object = await findObjectByCode(tx, tenantId, op.objectCode);
        if (!object) fail(`业务对象不存在：${op.objectCode}`);
        const fieldCodes = new Set(
          getFields(getObjectSchema(object))
            .map((field) => field.code)
            .filter((code): code is string => typeof code === 'string'),
        );
        for (const field of op.fields) {
          if (!fieldCodes.has(field)) fail(`公开表单字段不存在：${op.objectCode}.${field}`);
        }
        const rows = await tx
          .select()
          .from(publicForms)
          .where(and(eq(publicForms.tenantId, tenantId), eq(publicForms.code, op.code)))
          .for('update')
          .limit(1);
        const old = rows[0];
        const oldConfig = asObject(old?.configJson);
        const configJson: JsonObject = {
          ...oldConfig,
          ...(op.description !== undefined ? { description: op.description } : {}),
          ...(op.rateLimitPerMinute !== undefined
            ? { rateLimitPerMinute: op.rateLimitPerMinute }
            : {}),
          ...(op.submitMessage !== undefined ? { submitMessage: op.submitMessage } : {}),
          ...(op.submitFlow !== undefined ? { submitFlow: op.submitFlow } : {}),
        };
        if (configJson.rateLimitPerMinute === undefined) configJson.rateLimitPerMinute = 10;
        let expiresAt: Date | null = old?.expiresAt ?? null;
        if (op.expiresAt !== undefined) {
          if (op.expiresAt === null) {
            expiresAt = null;
          } else {
            const parsed = new Date(op.expiresAt);
            if (Number.isNaN(parsed.getTime())) fail('公开表单有效期格式不合法');
            expiresAt = parsed;
          }
        }
        const maxSubmissions =
          op.maxSubmissions === undefined ? (old?.maxSubmissions ?? null) : op.maxSubmissions;
        const passwordHash =
          op.passwordHash !== undefined ? op.passwordHash : (old?.passwordHash ?? null);
        const shareKey = op.shareKey ?? old?.shareKey ?? randomBytes(18).toString('base64url');
        const fieldsJson = [...new Set(op.fields)];
        if (old) {
          await tx
            .update(publicForms)
            .set({
              name: op.name,
              objectCode: op.objectCode,
              shareKey,
              enabled: op.enabled ?? old.enabled,
              fieldsJson,
              configJson,
              passwordHash,
              expiresAt,
              maxSubmissions,
              updatedAt: new Date(),
            })
            .where(and(eq(publicForms.tenantId, tenantId), eq(publicForms.id, old.id)));
          return [
            {
              op: 'public_form.upsert',
              code: old.code,
              name: old.name,
              objectCode: old.objectCode,
              fields: old.fieldsJson,
              enabled: old.enabled,
              description:
                typeof oldConfig.description === 'string' ? oldConfig.description : undefined,
              expiresAt: old.expiresAt ? old.expiresAt.toISOString() : null,
              maxSubmissions: old.maxSubmissions,
              rateLimitPerMinute:
                typeof oldConfig.rateLimitPerMinute === 'number'
                  ? oldConfig.rateLimitPerMinute
                  : undefined,
              submitMessage:
                typeof oldConfig.submitMessage === 'string' ? oldConfig.submitMessage : undefined,
              submitFlow: oldConfig.submitFlow === true,
              passwordHash: old.passwordHash,
              shareKey: old.shareKey,
            },
          ];
        }
        await tx.insert(publicForms).values({
          tenantId,
          code: op.code,
          name: op.name,
          objectCode: op.objectCode,
          shareKey,
          enabled: op.enabled ?? true,
          fieldsJson,
          configJson,
          passwordHash,
          expiresAt,
          maxSubmissions,
          createdBy: actorId,
        });
        return [{ op: 'public_form.remove', code: op.code }];
      }

      case 'public_form.remove': {
        const rows = await tx
          .select()
          .from(publicForms)
          .where(and(eq(publicForms.tenantId, tenantId), eq(publicForms.code, op.code)))
          .for('update')
          .limit(1);
        const old = rows[0];
        if (!old) return [];
        await tx
          .delete(publicForms)
          .where(and(eq(publicForms.tenantId, tenantId), eq(publicForms.id, old.id)));
        const oldConfig = asObject(old.configJson);
        return [
          {
            op: 'public_form.upsert',
            code: old.code,
            name: old.name,
            objectCode: old.objectCode,
            fields: old.fieldsJson,
            enabled: old.enabled,
            description: typeof oldConfig.description === 'string' ? oldConfig.description : undefined,
            expiresAt: old.expiresAt ? old.expiresAt.toISOString() : null,
            maxSubmissions: old.maxSubmissions,
            rateLimitPerMinute:
              typeof oldConfig.rateLimitPerMinute === 'number'
                ? oldConfig.rateLimitPerMinute
                : undefined,
            submitMessage:
              typeof oldConfig.submitMessage === 'string' ? oldConfig.submitMessage : undefined,
            submitFlow: oldConfig.submitFlow === true,
            passwordHash: old.passwordHash,
            shareKey: old.shareKey,
          },
        ];
      }
    }
  }
}
