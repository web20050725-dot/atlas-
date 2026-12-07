import { z } from 'zod';

const uuidSchema = z.string().uuid();
const codeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, '编码格式不合法');
const usernameSchema = z
  .string()
  .trim()
  .min(3, '账号至少 3 位')
  .max(64)
  .regex(
    /^[A-Za-z][A-Za-z0-9_.-]{2,63}$/,
    '账号需以字母开头，仅支持字母、数字、下划线、点和短横线',
  );
const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须为 YYYY-MM-DD')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, '日期不存在');

export const employmentInputSchema = z.object({
  id: uuidSchema.optional(),
  orgUnitId: uuidSchema,
  positionId: uuidSchema.nullable().optional(),
  gradeCode: codeSchema.nullable().optional(),
  managerId: uuidSchema.nullable().optional(),
  isPrimary: z.boolean(),
  startAt: dateSchema.optional(),
});

export const createUserSchema = z.object({
  username: usernameSchema,
  name: z.string().trim().min(1).max(100),
  phone: z.string().trim().max(32).optional(),
  email: z.string().trim().email().max(200).optional(),
  employeeNo: z.string().trim().max(64).optional(),
  password: z.string().min(10).max(200),
  employments: z.array(employmentInputSchema).min(1).max(20),
  roleIds: z.array(uuidSchema).max(50).optional(),
});

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    phone: z.string().trim().max(32).nullable().optional(),
    email: z.string().trim().email().max(200).nullable().optional(),
    employeeNo: z.string().trim().max(64).nullable().optional(),
    status: z.enum(['active', 'disabled']).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, '至少提供一个修改字段');

export const resetPasswordSchema = z.object({
  newPassword: z.string().min(10).max(200).optional(),
});

export const offboardSchema = z.object({
  transferToUserId: uuidSchema.optional(),
  revokeIdentities: z.boolean().default(true),
});

export const replaceEmploymentsSchema = z.object({
  employments: z.array(employmentInputSchema).min(1).max(20),
});

export const createInviteSchema = z.object({
  orgUnitId: uuidSchema.optional(),
  positionId: uuidSchema.optional(),
  roleIds: z.array(uuidSchema).max(50).default([]),
  maxUses: z.number().int().min(1).max(10000).optional(),
  expiresInHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 365)
    .default(168),
});

export const userListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  orgId: uuidSchema.optional(),
  includeSub: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
  status: z.enum(['active', 'disabled', 'deleted']).optional(),
  roleId: uuidSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const treeQuerySchema = z.object({
  includeArchived: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

export const importPreviewSchema = z.object({
  filename: z.string().trim().max(255).optional(),
  contentBase64: z.string().min(1),
});

export const importRowSchema = z.object({
  username: z.string().trim().min(1),
  name: z.string().trim().min(1),
  phone: z.string().trim().optional(),
  email: z.string().trim().optional(),
  employeeNo: z.string().trim().optional(),
  orgCode: z.string().trim().min(1),
  positionCode: z.string().trim().optional(),
  managerUsername: z.string().trim().optional(),
  isPrimary: z.boolean().default(false),
  startAt: z.string().trim().optional(),
});

export const importCommitSchema = z.object({
  rows: z.array(importRowSchema).min(1).max(5000),
  defaultPassword: z.string().min(10).max(200).optional(),
});

export type EmploymentInput = z.infer<typeof employmentInputSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type ReplaceEmploymentsInput = z.infer<typeof replaceEmploymentsSchema>;
export type OffboardInput = z.infer<typeof offboardSchema>;
export type CreateInviteInput = z.infer<typeof createInviteSchema>;
export type UserListQueryInput = z.infer<typeof userListQuerySchema>;
export type ImportRowInput = z.infer<typeof importRowSchema>;
