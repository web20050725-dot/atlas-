import { z } from 'zod';

export const loginRequestSchema = z.object({
  username: z.string().trim().min(1, '请输入账号').max(64),
  password: z.string().min(1, '请输入密码').max(200),
});

export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const currentUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  name: z.string(),
  employeeNo: z.string().optional(),
  isConfigAdmin: z.boolean(),
  permissions: z.array(z.string()),
  dataScope: z.string(),
  configVersion: z.number().int().nonnegative(),
  mustChangePassword: z.boolean().default(false),
});

export type CurrentUser = z.infer<typeof currentUserSchema>;

export const loginResponseSchema = z.object({
  user: currentUserSchema,
  /** 仅小程序等无 Cookie 客户端返回；网页端会话令牌只存在于 HttpOnly Cookie。 */
  token: z.string().optional(),
  /** 网页端从非 HttpOnly 的 atlas_csrf Cookie 读取；响应体同时返回便于前端首屏初始化。 */
  csrfToken: z.string().optional(),
});

export type LoginResponse = z.infer<typeof loginResponseSchema>;
