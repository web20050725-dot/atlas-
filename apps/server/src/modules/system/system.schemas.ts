import { z } from 'zod';

export const bootstrapRequestSchema = z.object({
  companyName: z.string().trim().min(2, '企业名称至少 2 个字符').max(100),
  adminUsername: z
    .string()
    .trim()
    .min(3, '管理员账号至少 3 位')
    .max(64)
    .regex(/^[A-Za-z0-9_.-]+$/, '管理员账号只能包含字母、数字、下划线、点和短横线'),
  adminName: z.string().trim().min(1).max(50).optional(),
  adminPassword: z.string().min(1, '请输入管理员密码').max(200),
});

export type BootstrapInputDto = z.infer<typeof bootstrapRequestSchema>;
