import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, emptyJsonObject, emptyTextArray, idColumn, ltree } from './shared';
import { tenants } from './system';
import { users } from './auth';

export const orgUnitTypes = pgTable(
  'org_unit_types',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    icon: text('icon'),
    allowedParents: text('allowed_parents').array().notNull().default(emptyTextArray),
    sort: integer('sort').notNull().default(0),
    isBuiltin: boolean('is_builtin').notNull().default(false),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('org_unit_types_tenant_code_unique').on(
      table.tenantId,
      table.code,
    ),
  }),
);

export const orgUnits = pgTable(
  'org_units',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    parentId: uuid('parent_id').references((): AnyPgColumn => orgUnits.id),
    typeCode: text('type_code').notNull(),
    name: text('name').notNull(),
    code: text('code').notNull(),
    leaderId: uuid('leader_id').references(() => users.id),
    path: ltree('path').notNull(),
    depth: integer('depth').notNull().default(0),
    sort: integer('sort').notNull().default(0),
    extra: jsonb('extra').$type<Record<string, unknown>>().notNull().default(emptyJsonObject),
    status: text('status').notNull().default('active'),
    createdAt: createdAtColumn(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('org_units_tenant_code_unique').on(table.tenantId, table.code),
  }),
);

export const jobGrades = pgTable(
  'job_grades',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    level: integer('level').notNull(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('job_grades_tenant_code_unique').on(table.tenantId, table.code),
  }),
);

export const positions = pgTable(
  'positions',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    gradeCode: text('grade_code'),
    description: text('description'),
    status: text('status').notNull().default('active'),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('positions_tenant_code_unique').on(table.tenantId, table.code),
  }),
);

export const employments = pgTable(
  'employments',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    orgUnitId: uuid('org_unit_id')
      .notNull()
      .references(() => orgUnits.id),
    positionId: uuid('position_id').references(() => positions.id),
    gradeCode: text('grade_code'),
    managerId: uuid('manager_id').references(() => users.id),
    isPrimary: boolean('is_primary').notNull().default(false),
    startAt: date('start_at')
      .notNull()
      .default(sql`CURRENT_DATE`),
    endAt: date('end_at'),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    primaryActiveUnique: uniqueIndex('ux_employments_primary')
      .on(table.tenantId, table.userId)
      .where(sql`is_primary = true AND end_at IS NULL`),
  }),
);
