import { z } from 'zod';
import { loginRequestSchema } from '@atlas/shared-types';

export const loginSchema = loginRequestSchema.extend({
  clientType: z
    .enum(['web', 'h5', 'mp_weixin', 'mp_dingtalk', 'mp_feishu', 'wecom'])
    .default('web'),
});

export type ServerLoginInput = z.infer<typeof loginSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码').max(200),
  newPassword: z.string().min(1, '请输入新密码').max(200),
});

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const inviteAcceptSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, '账号至少 3 位')
    .max(64, '账号最多 64 位')
    .regex(/^[A-Za-z0-9_.-]+$/, '账号只能包含字母、数字、下划线、点和短横线'),
  name: z.string().trim().min(1, '请输入姓名').max(50),
  password: z.string().min(1, '请输入密码').max(200),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{6,20}$/, '手机号格式不正确')
    .optional(),
});

export type InviteAcceptInput = z.infer<typeof inviteAcceptSchema>;

export const auditQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  userId: z.string().uuid().optional(),
  action: z.string().trim().min(1).max(100).optional(),
  result: z.enum(['ok', 'denied', 'failed']).optional(),
  traceId: z.string().trim().min(1).max(128).optional(),
});

export type AuditQueryInput = z.infer<typeof auditQuerySchema>;
