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

/** WP-30：知识库检索增强 / OCR 策略配置。 */
export const kbRetrievalSettingsSchema = z.object({
  ocrPolicy: z.enum(['auto', 'caption_only', 'full']).optional(),
  screenshotScoreFactor: z.number().min(0.1).max(1).optional(),
  queryRewriteEnabled: z.boolean().optional(),
  rerankEnabled: z.boolean().optional(),
  visionEnabled: z.boolean().optional(),
  ocrTimeoutMs: z.number().int().min(500).max(30_000).optional(),
});
export type KbRetrievalSettingsDto = z.infer<typeof kbRetrievalSettingsSchema>;

export const kbEvalCaseCreateSchema = z.object({
  question: z.string().trim().min(1).max(500),
  expectedDocIds: z.array(z.string().uuid()).max(20).optional(),
  expectedKeywords: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  topK: z.number().int().min(1).max(20).optional(),
});
export type KbEvalCaseCreateDto = z.infer<typeof kbEvalCaseCreateSchema>;

export const kbEvalCaseListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type KbEvalCaseListQueryDto = z.infer<typeof kbEvalCaseListQuerySchema>;

export const kbEvalRunCreateSchema = z.object({
  caseIds: z.array(z.string().uuid()).max(200).optional(),
  topK: z.number().int().min(1).max(20).optional(),
});
export type KbEvalRunCreateDto = z.infer<typeof kbEvalRunCreateSchema>;

export const kbEvalRunListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type KbEvalRunListQueryDto = z.infer<typeof kbEvalRunListQuerySchema>;
