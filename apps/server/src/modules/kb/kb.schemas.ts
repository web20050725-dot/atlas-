import { z } from 'zod';

export const kbUploadQuerySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  category: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{1,31}$/)
    .optional(),
  deptOrgId: z.string().uuid().optional(),
});
export type KbUploadQueryDto = z.infer<typeof kbUploadQuerySchema>;

export const kbListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['active', 'archived']).optional(),
  category: z.string().trim().max(32).optional(),
});
export type KbListQueryDto = z.infer<typeof kbListQuerySchema>;

export const kbMissedQuerySchema = z.object({
  resolved: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type KbMissedQueryDto = z.infer<typeof kbMissedQuerySchema>;
