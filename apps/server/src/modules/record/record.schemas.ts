import { z } from 'zod';

const uuidSchema = z.string().uuid();
const objectCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, '业务对象编码格式不合法');

export const recordQuerySchema = z.object({
  viewCode: z.string().trim().max(64).optional(),
  filterAst: z.unknown().optional(),
  q: z.string().trim().max(200).optional(),
  sorts: z
    .array(
      z.object({
        field: z.string().trim().min(1).max(64),
        direction: z.enum(['asc', 'desc']).default('desc'),
      }),
    )
    .max(10)
    .optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(100).default(20),
});

export const recordCreateSchema = z.object({
  data: z.record(z.unknown()).default({}),
  subtables: z.record(z.array(z.record(z.unknown())).max(1000)).optional(),
  submit: z.boolean().default(false),
  starterChoices: z.record(z.array(uuidSchema).max(50)).optional(),
});

export const recordUpdateSchema = z.object({
  data: z.record(z.unknown()).default({}),
  subtables: z.record(z.array(z.record(z.unknown())).max(1000)).optional(),
  version: z.number().int().min(1),
});

export const recordActionSchema = z.object({
  action: z.string().trim().min(1).max(64),
  comment: z.string().trim().max(2000).optional(),
  data: z.record(z.unknown()).optional(),
});

export const recordCommentSchema = z.object({
  content: z.string().trim().min(1).max(2000),
  mentionIds: z.array(uuidSchema).max(50).default([]),
  attachments: z.array(z.unknown()).max(20).default([]),
});

export const recordHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const recordImportPreviewSchema = z.object({
  filename: z.string().trim().max(200).optional(),
  contentBase64: z.string().min(1).max(30_000_000),
});

export const recordImportCommitSchema = z.object({
  token: z.string().trim().min(16).max(200),
});

export const recordExportSchema = z.object({
  viewCode: z.string().trim().max(64).optional(),
  filterAst: z.unknown().optional(),
  q: z.string().trim().max(200).optional(),
  sorts: z
    .array(
      z.object({
        field: z.string().trim().min(1).max(64),
        direction: z.enum(['asc', 'desc']).default('desc'),
      }),
    )
    .max(10)
    .optional(),
  limit: z.number().int().min(1).max(50_000).default(1000),
});

export const recordPrintSchema = z.object({
  templateCode: z.string().trim().max(64).optional(),
  format: z.enum(['pdf', 'html']).default('html'),
});

export const recordIdSchema = uuidSchema;
export { objectCodeSchema };

export type RecordQueryInput = z.infer<typeof recordQuerySchema>;
export type RecordCreateInput = z.infer<typeof recordCreateSchema>;
export type RecordUpdateInput = z.infer<typeof recordUpdateSchema>;
export type RecordActionInput = z.infer<typeof recordActionSchema>;
export type RecordCommentInput = z.infer<typeof recordCommentSchema>;
export type RecordImportPreviewInput = z.infer<typeof recordImportPreviewSchema>;
export type RecordImportCommitInput = z.infer<typeof recordImportCommitSchema>;
export type RecordExportInput = z.infer<typeof recordExportSchema>;
export type RecordPrintInput = z.infer<typeof recordPrintSchema>;
