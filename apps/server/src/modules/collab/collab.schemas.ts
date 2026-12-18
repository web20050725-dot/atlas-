import { z } from 'zod';

const uuidSchema = z.string().uuid();
const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), '日期不合法');

const pagination = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};

export const reportTemplateCodes = ['daily', 'weekly', 'monthly', 'shift'] as const;
export type ReportTemplateCode = (typeof reportTemplateCodes)[number];

export const projectTaskStatuses = ['todo', 'in_progress', 'review', 'done'] as const;
export type ProjectTaskStatus = (typeof projectTaskStatuses)[number];

export const projectTaskPriorities = ['low', 'medium', 'high', 'urgent'] as const;
export type ProjectTaskPriority = (typeof projectTaskPriorities)[number];

/* ------------------------------- 公告 ------------------------------- */

export const createAnnouncementSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    content: z.string().trim().min(1).max(20000),
    pinned: z.boolean().optional().default(false),
    targetAll: z.boolean().optional().default(false),
    targetOrgIds: z.array(uuidSchema).max(50).optional().default([]),
  })
  .superRefine((value, ctx) => {
    if (!value.targetAll && value.targetOrgIds.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '请选择公告可见部门，或设置为全员可见',
        path: ['targetOrgIds'],
      });
    }
  });
export type CreateAnnouncementInput = z.infer<typeof createAnnouncementSchema>;

export const announcementListQuerySchema = z.object({
  ...pagination,
  includeArchived: z.coerce.boolean().optional().default(false),
});
export type AnnouncementListQueryInput = z.infer<typeof announcementListQuerySchema>;

/* ------------------------------- 汇报 ------------------------------- */

export const createReportSchema = z.object({
  templateCode: z.enum(reportTemplateCodes),
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(20000),
  dataJson: z.record(z.unknown()).optional().default({}),
  reportDate: dateStringSchema.optional(),
});
export type CreateReportInput = z.infer<typeof createReportSchema>;

export const reportListQuerySchema = z.object({
  scope: z.enum(['mine', 'team']).optional().default('mine'),
  templateCode: z.enum(reportTemplateCodes).optional(),
  reportDate: dateStringSchema.optional(),
  ...pagination,
});
export type ReportListQueryInput = z.infer<typeof reportListQuerySchema>;

export const reviewReportSchema = z.object({
  comment: z.string().trim().max(2000).optional().default(''),
});
export type ReviewReportInput = z.infer<typeof reviewReportSchema>;

export const reportCommentSchema = z.object({
  content: z.string().trim().min(1).max(2000),
});
export type ReportCommentInput = z.infer<typeof reportCommentSchema>;

export const missingReportQuerySchema = z.object({
  date: dateStringSchema.optional(),
  templateCode: z.enum(reportTemplateCodes).optional().default('daily'),
});
export type MissingReportQueryInput = z.infer<typeof missingReportQuerySchema>;

export const createLeaveDaysSchema = z.object({
  userId: uuidSchema,
  dates: z.array(dateStringSchema).min(1).max(31),
  reason: z.string().trim().max(200).optional(),
});
export type CreateLeaveDaysInput = z.infer<typeof createLeaveDaysSchema>;

/* ------------------------------- 日程 ------------------------------- */

export const createScheduleSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(5000).optional().default(''),
    location: z.string().trim().max(200).nullable().optional(),
    startAt: z.coerce.date(),
    endAt: z.coerce.date(),
    allDay: z.boolean().optional().default(false),
    participantIds: z.array(uuidSchema).max(100).optional().default([]),
    recurrenceRule: z.string().trim().max(500).nullable().optional(),
    reminderMinutes: z.number().int().min(0).max(10080).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.endAt.getTime() <= value.startAt.getTime()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '结束时间必须晚于开始时间', path: ['endAt'] });
    }
  });
export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;

export const scheduleListQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
export type ScheduleListQueryInput = z.infer<typeof scheduleListQuerySchema>;

export const completeScheduleSchema = z.object({
  occurrenceStart: z.coerce.date(),
});
export type CompleteScheduleInput = z.infer<typeof completeScheduleSchema>;

/* ------------------------------- 项目与任务 ------------------------------- */

export const createProjectSchema = z
  .object({
    code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/, '项目编码仅支持字母、数字、下划线、中划线'),
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(5000).optional().default(''),
    ownerId: uuidSchema.optional(),
    startDate: dateStringSchema.optional(),
    endDate: dateStringSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.startDate && value.endDate && value.endDate < value.startDate) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '结束日期不能早于开始日期', path: ['endDate'] });
    }
  });
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(5000).optional(),
    status: z.enum(['active', 'archived']).optional(),
    ownerId: uuidSchema.optional(),
    startDate: dateStringSchema.nullable().optional(),
    endDate: dateStringSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: '至少修改一个字段' });
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

export const createProjectVersionSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    startDate: dateStringSchema.optional(),
    endDate: dateStringSchema.optional(),
    status: z.enum(['active', 'done']).optional().default('active'),
  })
  .superRefine((value, ctx) => {
    if (value.startDate && value.endDate && value.endDate < value.startDate) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '结束日期不能早于开始日期', path: ['endDate'] });
    }
  });
export type CreateProjectVersionInput = z.infer<typeof createProjectVersionSchema>;

export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).optional().default(''),
  versionId: uuidSchema.nullable().optional(),
  assigneeId: uuidSchema.nullable().optional(),
  priority: z.enum(projectTaskPriorities).optional().default('medium'),
  status: z.enum(projectTaskStatuses).optional().default('todo'),
  dueDate: dateStringSchema.nullable().optional(),
  sort: z.number().int().min(0).max(1000000).optional(),
});
export type CreateTaskInput = z.infer<typeof createTaskSchema>;

export const updateTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(5000).optional(),
    versionId: uuidSchema.nullable().optional(),
    assigneeId: uuidSchema.nullable().optional(),
    priority: z.enum(projectTaskPriorities).optional(),
    status: z.enum(projectTaskStatuses).optional(),
    dueDate: dateStringSchema.nullable().optional(),
    sort: z.number().int().min(0).max(1000000).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: '至少修改一个字段' });
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

export const taskCommentSchema = z.object({
  content: z.string().trim().min(1).max(2000),
});
export type TaskCommentInput = z.infer<typeof taskCommentSchema>;

export const timelineQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type TimelineQueryInput = z.infer<typeof timelineQuerySchema>;

/* ------------------------------- 文档库 ------------------------------- */

export const createDocSpaceSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional().default(''),
});
export type CreateDocSpaceInput = z.infer<typeof createDocSpaceSchema>;

export const createDocFolderSchema = z.object({
  spaceId: uuidSchema,
  parentId: uuidSchema.nullable().optional(),
  name: z.string().trim().min(1).max(200),
});
export type CreateDocFolderInput = z.infer<typeof createDocFolderSchema>;

export const setDocFolderPermissionsSchema = z.object({
  permissions: z
    .array(
      z
        .object({
          subjectType: z.enum(['user', 'org_unit', 'all']),
          subjectId: uuidSchema.nullable().optional(),
          access: z.enum(['read', 'write']),
          includeSubOrg: z.boolean().optional().default(true),
        })
        .superRefine((value, ctx) => {
          if (value.subjectType !== 'all' && !value.subjectId) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: '请选择授权对象',
              path: ['subjectId'],
            });
          }
          if (value.subjectType === 'all' && value.subjectId) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: '全员授权不需要指定对象',
              path: ['subjectId'],
            });
          }
        }),
    )
    .max(50),
});
export type SetDocFolderPermissionsInput = z.infer<typeof setDocFolderPermissionsSchema>;

export const createDocDocumentSchema = z.object({
  folderId: uuidSchema,
  title: z.string().trim().min(1).max(200),
  fileId: uuidSchema,
  changeNote: z.string().trim().max(500).optional(),
});
export type CreateDocDocumentInput = z.infer<typeof createDocDocumentSchema>;

export const createDocVersionSchema = z.object({
  fileId: uuidSchema,
  changeNote: z.string().trim().max(500).optional(),
});
export type CreateDocVersionInput = z.infer<typeof createDocVersionSchema>;

export const createDocShareSchema = z.object({
  expiresAt: z.coerce.date().optional(),
});
export type CreateDocShareInput = z.infer<typeof createDocShareSchema>;

export const docListQuerySchema = z.object({
  folderId: uuidSchema.optional(),
  spaceId: uuidSchema.optional(),
});
export type DocListQueryInput = z.infer<typeof docListQuerySchema>;