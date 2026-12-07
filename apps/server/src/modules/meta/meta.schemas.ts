import { z } from 'zod';

export const objectListQuerySchema = z.object({
  includeArchived: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

export const savePersonalViewSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, '视图编码格式不合法'),
  name: z.string().trim().min(1).max(100),
  config: z.record(z.unknown()),
});

export type SavePersonalViewInput = z.infer<typeof savePersonalViewSchema>;
