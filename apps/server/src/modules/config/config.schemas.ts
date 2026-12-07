import { z } from 'zod';
import { changesetDraftSchema } from '@atlas/changeset';

export const createChangesetSchema = changesetDraftSchema.extend({
  title: z.string().trim().min(1).max(200),
  reason: z.string().trim().max(1000).optional(),
  conversationId: z.string().uuid().optional(),
});

export const applyChangesetSchema = z.object({
  confirmHighRisk: z.boolean().optional().default(false),
});

export const rejectChangesetSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const changesetListQuerySchema = z.object({
  status: z.enum(['draft', 'validated', 'applied', 'rejected', 'rolled_back']).optional(),
  source: z.enum(['ui', 'agent', 'template', 'api', 'rollback']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const configImportSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  reason: z.string().trim().max(1000).optional(),
  package: z
    .object({
      format: z.literal('atlas-config'),
      version: z.number().int().positive(),
      ops: z.array(z.unknown()).min(1),
    })
    .passthrough(),
});

export type CreateChangesetInput = z.infer<typeof createChangesetSchema>;
export type ChangesetListQueryInput = z.infer<typeof changesetListQuerySchema>;
export type ConfigImportInput = z.infer<typeof configImportSchema>;
