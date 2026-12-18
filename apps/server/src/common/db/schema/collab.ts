import {
  bigint,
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
import {
  createdAtColumn,
  emptyJsonObject,
  emptyUuidArray,
  idColumn,
  updatedAtColumn,
} from './shared';
import { tenants } from './system';
import { users } from './auth';
import { orgUnits } from './org';
import { files } from './report';

/* ------------------------------- 公告 ------------------------------- */

export const collabAnnouncements = pgTable('collab_announcements', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  title: text('title').notNull(),
  content: text('content').notNull(),
  pinned: boolean('pinned').notNull().default(false),
  status: text('status').notNull().default('published'),
  targetAll: boolean('target_all').notNull().default(false),
  targetOrgIds: uuid('target_org_ids').array().notNull().default(emptyUuidArray),
  publishedBy: uuid('published_by')
    .notNull()
    .references(() => users.id),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

export const collabAnnouncementRecipients = pgTable(
  'collab_announcement_recipients',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    announcementId: uuid('announcement_id')
      .notNull()
      .references(() => collabAnnouncements.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    announcementUserUnique: uniqueIndex('ux_collab_announcement_recipients').on(
      table.announcementId,
      table.userId,
    ),
  }),
);

export const collabAnnouncementReads = pgTable(
  'collab_announcement_reads',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    announcementId: uuid('announcement_id')
      .notNull()
      .references(() => collabAnnouncements.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    announcementUserUnique: uniqueIndex('ux_collab_announcement_reads').on(
      table.announcementId,
      table.userId,
    ),
  }),
);

/* ------------------------------- 汇报 ------------------------------- */

export const collabReports = pgTable(
  'collab_reports',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    templateCode: text('template_code').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    dataJson: jsonb('data_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    reportDate: date('report_date', { mode: 'string' }).notNull(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id),
    orgUnitId: uuid('org_unit_id').references(() => orgUnits.id),
    status: text('status').notNull().default('submitted'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
    reviewerId: uuid('reviewer_id').references(() => users.id),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewComment: text('review_comment'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    authorTemplateDateUnique: uniqueIndex('ux_collab_reports_author_template_date').on(
      table.tenantId,
      table.authorId,
      table.templateCode,
      table.reportDate,
    ),
  }),
);

export const collabReportComments = pgTable('collab_report_comments', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  reportId: uuid('report_id')
    .notNull()
    .references(() => collabReports.id, { onDelete: 'cascade' }),
  authorId: uuid('author_id')
    .notNull()
    .references(() => users.id),
  content: text('content').notNull(),
  createdAt: createdAtColumn(),
});

export const collabLeaveDays = pgTable(
  'collab_leave_days',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    leaveDate: date('leave_date', { mode: 'string' }).notNull(),
    reason: text('reason'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    userDateUnique: uniqueIndex('ux_collab_leave_days').on(
      table.tenantId,
      table.userId,
      table.leaveDate,
    ),
  }),
);

export const collabReportReminders = pgTable(
  'collab_report_reminders',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    reportDate: date('report_date', { mode: 'string' }).notNull(),
    templateCode: text('template_code').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    reminderUnique: uniqueIndex('ux_collab_report_reminders').on(
      table.tenantId,
      table.userId,
      table.reportDate,
      table.templateCode,
    ),
  }),
);

/* ------------------------------- 日程 ------------------------------- */

export const collabSchedules = pgTable('collab_schedules', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  location: text('location'),
  startAt: timestamp('start_at', { withTimezone: true }).notNull(),
  endAt: timestamp('end_at', { withTimezone: true }).notNull(),
  allDay: boolean('all_day').notNull().default(false),
  organizerId: uuid('organizer_id')
    .notNull()
    .references(() => users.id),
  recurrenceRule: text('recurrence_rule'),
  reminderMinutes: integer('reminder_minutes'),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

export const collabScheduleParticipants = pgTable(
  'collab_schedule_participants',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => collabSchedules.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    scheduleUserUnique: uniqueIndex('ux_collab_schedule_participants').on(
      table.scheduleId,
      table.userId,
    ),
  }),
);

export const collabScheduleCompletions = pgTable(
  'collab_schedule_completions',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => collabSchedules.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    occurrenceStartAt: timestamp('occurrence_start_at', { withTimezone: true }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    completionUnique: uniqueIndex('ux_collab_schedule_completions').on(
      table.scheduleId,
      table.userId,
      table.occurrenceStartAt,
    ),
  }),
);

export const collabScheduleReminders = pgTable(
  'collab_schedule_reminders',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => collabSchedules.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    occurrenceStartAt: timestamp('occurrence_start_at', { withTimezone: true }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    reminderUnique: uniqueIndex('ux_collab_schedule_reminders').on(
      table.scheduleId,
      table.userId,
      table.occurrenceStartAt,
    ),
  }),
);

/* ------------------------------- 项目与任务 ------------------------------- */

export const collabProjects = pgTable(
  'collab_projects',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    status: text('status').notNull().default('active'),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    startDate: date('start_date', { mode: 'string' }),
    endDate: date('end_date', { mode: 'string' }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('ux_collab_projects_tenant_code').on(table.tenantId, table.code),
  }),
);

export const collabProjectVersions = pgTable('collab_project_versions', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  projectId: uuid('project_id')
    .notNull()
    .references(() => collabProjects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  startDate: date('start_date', { mode: 'string' }),
  endDate: date('end_date', { mode: 'string' }),
  status: text('status').notNull().default('active'),
  sort: integer('sort').notNull().default(0),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

export const collabTasks = pgTable('collab_tasks', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  projectId: uuid('project_id')
    .notNull()
    .references(() => collabProjects.id, { onDelete: 'cascade' }),
  versionId: uuid('version_id').references(() => collabProjectVersions.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  status: text('status').notNull().default('todo'),
  priority: text('priority').notNull().default('medium'),
  assigneeId: uuid('assignee_id').references(() => users.id),
  creatorId: uuid('creator_id')
    .notNull()
    .references(() => users.id),
  dueDate: date('due_date', { mode: 'string' }),
  sort: integer('sort').notNull().default(0),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

export const collabTaskComments = pgTable('collab_task_comments', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  taskId: uuid('task_id')
    .notNull()
    .references(() => collabTasks.id, { onDelete: 'cascade' }),
  authorId: uuid('author_id')
    .notNull()
    .references(() => users.id),
  content: text('content').notNull(),
  createdAt: createdAtColumn(),
});

export const collabProjectActivities = pgTable('collab_project_activities', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  projectId: uuid('project_id')
    .notNull()
    .references(() => collabProjects.id, { onDelete: 'cascade' }),
  taskId: uuid('task_id').references(() => collabTasks.id, { onDelete: 'set null' }),
  actorId: uuid('actor_id')
    .notNull()
    .references(() => users.id),
  action: text('action').notNull(),
  detailJson: jsonb('detail_json')
    .$type<Record<string, unknown>>()
    .notNull()
    .default(emptyJsonObject),
  createdAt: createdAtColumn(),
});

/* ------------------------------- 文档库 ------------------------------- */

export const collabDocSpaces = pgTable('collab_doc_spaces', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

export const collabDocFolders = pgTable('collab_doc_folders', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  spaceId: uuid('space_id')
    .notNull()
    .references(() => collabDocSpaces.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id').references((): AnyPgColumn => collabDocFolders.id, {
    onDelete: 'cascade',
  }),
  name: text('name').notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

export const collabDocPermissions = pgTable('collab_doc_permissions', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  folderId: uuid('folder_id')
    .notNull()
    .references(() => collabDocFolders.id, { onDelete: 'cascade' }),
  subjectType: text('subject_type').notNull(),
  subjectId: uuid('subject_id'),
  access: text('access').notNull().default('read'),
  includeSubOrg: boolean('include_sub_org').notNull().default(true),
  createdAt: createdAtColumn(),
});

export const collabDocDocuments = pgTable('collab_doc_documents', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  spaceId: uuid('space_id')
    .notNull()
    .references(() => collabDocSpaces.id, { onDelete: 'cascade' }),
  folderId: uuid('folder_id')
    .notNull()
    .references(() => collabDocFolders.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  fileId: uuid('file_id')
    .notNull()
    .references(() => files.id),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  version: integer('version').notNull().default(1),
  uploadedBy: uuid('uploaded_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

export const collabDocVersions = pgTable(
  'collab_doc_versions',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    documentId: uuid('document_id')
      .notNull()
      .references(() => collabDocDocuments.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    fileId: uuid('file_id')
      .notNull()
      .references(() => files.id),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    changeNote: text('change_note'),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    documentVersionUnique: uniqueIndex('ux_collab_doc_versions').on(
      table.documentId,
      table.version,
    ),
  }),
);

export const collabDocShares = pgTable(
  'collab_doc_shares',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    documentId: uuid('document_id')
      .notNull()
      .references(() => collabDocDocuments.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAtColumn(),
  },
  (table) => ({
    tokenHashUnique: uniqueIndex('ux_collab_doc_shares_token_hash').on(table.tokenHash),
  }),
);

export type CollabAnnouncementRow = typeof collabAnnouncements.$inferSelect;
export type CollabReportRow = typeof collabReports.$inferSelect;
export type CollabScheduleRow = typeof collabSchedules.$inferSelect;
export type CollabProjectRow = typeof collabProjects.$inferSelect;
export type CollabTaskRow = typeof collabTasks.$inferSelect;
export type CollabDocDocumentRow = typeof collabDocDocuments.$inferSelect;
export type CollabDocFolderRow = typeof collabDocFolders.$inferSelect;
export type CollabReportCommentRow = typeof collabReportComments.$inferSelect;
export type CollabTaskCommentRow = typeof collabTaskComments.$inferSelect;
export type CollabProjectVersionRow = typeof collabProjectVersions.$inferSelect;
export type CollabDocVersionRow = typeof collabDocVersions.$inferSelect;
export type CollabDocSpaceRow = typeof collabDocSpaces.$inferSelect;
export type CollabDocPermissionRow = typeof collabDocPermissions.$inferSelect;