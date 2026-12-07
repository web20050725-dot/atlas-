import { boolean, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, emptyUuidArray, idColumn, updatedAtColumn } from './shared';
import { tenants } from './system';

export const roles = pgTable(
  'roles',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    isBuiltin: boolean('is_builtin').notNull().default(false),
    isConfigAdmin: boolean('is_config_admin').notNull().default(false),
    status: text('status').notNull().default('active'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('roles_tenant_code_unique').on(table.tenantId, table.code),
  }),
);

export const rolePermissions = pgTable(
  'role_permissions',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permCode: text('perm_code').notNull(),
  },
  (table) => ({
    rolePermUnique: uniqueIndex('role_permissions_role_perm_unique').on(
      table.roleId,
      table.permCode,
    ),
  }),
);

export const roleDataScopes = pgTable(
  'role_data_scopes',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    objectCode: text('object_code').notNull(),
    scopeType: text('scope_type').notNull(),
    orgUnitIds: uuid('org_unit_ids').array().notNull().default(emptyUuidArray),
    conditionAst: jsonb('condition_ast').$type<unknown>(),
  },
  (table) => ({
    roleObjectUnique: uniqueIndex('role_data_scopes_role_object_unique').on(
      table.roleId,
      table.objectCode,
    ),
  }),
);

export const roleFieldPerms = pgTable(
  'role_field_perms',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    objectCode: text('object_code').notNull(),
    fieldCode: text('field_code').notNull(),
    access: text('access').notNull(),
  },
  (table) => ({
    roleFieldUnique: uniqueIndex('role_field_perms_role_object_field_unique').on(
      table.roleId,
      table.objectCode,
      table.fieldCode,
    ),
  }),
);

export const roleAssignments = pgTable(
  'role_assignments',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    subjectType: text('subject_type').notNull(),
    subjectId: uuid('subject_id').notNull(),
    includeSubOrg: boolean('include_sub_org').notNull().default(false),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    roleSubjectUnique: uniqueIndex('role_assignments_role_subject_unique').on(
      table.tenantId,
      table.roleId,
      table.subjectType,
      table.subjectId,
    ),
  }),
);
