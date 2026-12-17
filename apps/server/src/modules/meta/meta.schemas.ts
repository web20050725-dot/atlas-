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

export const saveSearchSchemeSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, '搜索方案编码格式不合法')
    .optional(),
  name: z.string().trim().min(1).max(100),
  shared: z.boolean().optional(),
  config: z
    .object({
      filterAst: z.unknown().optional(),
      sorts: z
        .array(
          z.object({
            field: z.string().min(1).max(64),
            direction: z.enum(['asc', 'desc']),
          }),
        )
        .max(5)
        .optional(),
      q: z.string().trim().max(200).optional(),
    })
    .strict(),
});

export type SaveSearchSchemeInput = z.infer<typeof saveSearchSchemeSchema>;
