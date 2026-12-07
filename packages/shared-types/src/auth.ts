import { z } from 'zod';

export const loginRequestSchema = z.object({
  username: z.string().min(1, '请输入账号'),
  password: z.string().min(1, '请输入密码'),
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
});

export type CurrentUser = z.infer<typeof currentUserSchema>;

export const loginResponseSchema = z.object({
  user: currentUserSchema,
});

export type LoginResponse = z.infer<typeof loginResponseSchema>;
