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

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  serviceUsername: z
    .string()
    .trim()
    .min(3)
    .max(64)
    .regex(/^[A-Za-z0-9_.-]+$/)
    .optional(),
  serviceName: z.string().trim().min(1).max(50).optional(),
  roleCodes: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  allowedScopes: z
    .array(z.enum(['records:read', 'records:write', 'changesets:propose', 'org:sync']))
    .min(1),
  ipWhitelist: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  rateLimitRpm: z.number().int().min(1).max(100_000).optional(),
  expiresAt: z.string().datetime().optional(),
});

export type CreateApiKeyDto = z.infer<typeof createApiKeySchema>;
