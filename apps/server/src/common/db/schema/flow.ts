import {
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, emptyJsonObject, emptyTextArray, idColumn } from './shared';
import { tenants } from './system';
import { users } from './auth';
import { orgUnits } from './org';
import { records } from './meta';

export const flowDefs = pgTable(
  'flow_defs',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    objectCode: text('object_code').notNull(),
    version: integer('version').notNull().default(1),
    definitionJson: jsonb('definition_json').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('published'),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    codeVersionUnique: uniqueIndex('flow_defs_tenant_code_version_unique').on(
      table.tenantId,
      table.code,
      table.version,
    ),
  }),
);

export const flowInstances = pgTable('flow_instances', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  flowCode: text('flow_code').notNull(),
  flowVersion: integer('flow_version').notNull(),
  recordId: uuid('record_id')
    .notNull()
    .references(() => records.id),
  objectCode: text('object_code').notNull(),
  status: text('status').notNull(),
  currentNodeIds: text('current_node_ids').array().notNull().default(emptyTextArray),
  branchState: jsonb('branch_state')
    .$type<Record<string, unknown>>()
    .notNull()
    .default(emptyJsonObject),
  startedBy: uuid('started_by')
    .notNull()
    .references(() => users.id),
  startedOrgId: uuid('started_org_id').references(() => orgUnits.id),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
});

export const flowTasks = pgTable('flow_tasks', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  instanceId: uuid('instance_id')
    .notNull()
    .references(() => flowInstances.id, { onDelete: 'cascade' }),
  recordId: uuid('record_id')
    .notNull()
    .references(() => records.id),
  nodeId: text('node_id').notNull(),
  nodeName: text('node_name').notNull(),
  assigneeId: uuid('assignee_id')
    .notNull()
    .references(() => users.id),
  taskType: text('task_type').notNull(),
  seq: integer('seq').notNull().default(0),
  status: text('status').notNull(),
  action: text('action'),
  comment: text('comment'),
  dueAt: timestamp('due_at', { withTimezone: true }),
  remindedAt: timestamp('reminded_at', { withTimezone: true }),
  createdAt: createdAtColumn(),
  doneAt: timestamp('done_at', { withTimezone: true }),
});

export const flowLogs = pgTable('flow_logs', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  instanceId: uuid('instance_id')
    .notNull()
    .references(() => flowInstances.id, { onDelete: 'cascade' }),
  nodeId: text('node_id'),
  taskId: uuid('task_id'),
  actorId: uuid('actor_id'),
  action: text('action').notNull(),
  comment: text('comment'),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default(emptyJsonObject),
  createdAt: createdAtColumn(),
});

export const flowDelegations = pgTable('flow_delegations', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  fromUserId: uuid('from_user_id')
    .notNull()
    .references(() => users.id),
  toUserId: uuid('to_user_id')
    .notNull()
    .references(() => users.id),
  flowCodes: text('flow_codes').array().notNull().default(emptyTextArray),
  startAt: timestamp('start_at', { withTimezone: true }).notNull(),
  endAt: timestamp('end_at', { withTimezone: true }).notNull(),
  enabled: boolean('enabled').notNull().default(true),
});
