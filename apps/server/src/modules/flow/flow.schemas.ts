import { z } from 'zod';

const uuidSchema = z.string().uuid();
const flowCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, '流程编码格式不合法');

export const flowDefinitionQuerySchema = z.object({
  version: z.coerce.number().int().min(1).optional(),
  includeArchived: z.coerce.boolean().default(false),
});

export const flowStartSchema = z.object({
  flowCode: flowCodeSchema,
  recordId: uuidSchema,
  starterChoices: z.record(z.array(uuidSchema).max(50)).optional(),
});

export const flowSimulateSchema = z.object({
  flowCode: flowCodeSchema,
  definition: z.unknown().optional(),
  starterId: uuidSchema.optional(),
  formData: z.record(z.unknown()).default({}),
});

export const flowTaskQuerySchema = z.object({
  tab: z.enum(['pending', 'done', 'started', 'cc']).default('pending'),
  objectCode: z.string().trim().max(64).optional(),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const flowApproveSchema = z.object({
  comment: z.string().trim().max(2000).optional(),
  formPatch: z.record(z.unknown()).optional(),
});

export const flowRejectSchema = z.object({
  comment: z.string().trim().min(1).max(2000),
  returnTarget: z.enum(['starter', 'prev', 'node']),
  targetNodeId: z.string().trim().min(1).max(128).optional(),
});

export const flowTransferSchema = z.object({
  toUserId: uuidSchema,
  comment: z.string().trim().min(1).max(2000),
});

export const flowAddSignSchema = z.object({
  mode: z.enum(['before', 'after']),
  userIds: z.array(uuidSchema).min(1).max(20),
  comment: z.string().trim().max(2000).optional(),
});

export const flowBatchApproveSchema = z.object({
  taskIds: z.array(uuidSchema).min(1).max(100),
  comment: z.string().trim().max(2000).optional(),
});

export const flowInstanceIdSchema = z.object({
  id: uuidSchema,
});

export const flowDelegationSchema = z
  .object({
    toUserId: uuidSchema,
    flowCodes: z.array(z.string().trim().min(1).max(64)).max(100).default([]),
    startAt: z.coerce.date(),
    endAt: z.coerce.date(),
  })
  .refine((input) => input.endAt.getTime() > input.startAt.getTime(), {
    message: '代理结束时间必须晚于开始时间',
    path: ['endAt'],
  });

export const flowDelegationListSchema = z.object({
  includeDisabled: z.coerce.boolean().default(false),
});

export const flowDelegationIdSchema = z.object({
  id: uuidSchema,
});

export const flowTimeoutScanSchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export type FlowStartInput = z.infer<typeof flowStartSchema>;
export type FlowSimulateInput = z.infer<typeof flowSimulateSchema>;
export type FlowTaskQueryInput = z.infer<typeof flowTaskQuerySchema>;
export type FlowApproveInput = z.infer<typeof flowApproveSchema>;
export type FlowRejectInput = z.infer<typeof flowRejectSchema>;
export type FlowTransferInput = z.infer<typeof flowTransferSchema>;
export type FlowAddSignInput = z.infer<typeof flowAddSignSchema>;
export type FlowBatchApproveInput = z.infer<typeof flowBatchApproveSchema>;
export type FlowDelegationInput = z.infer<typeof flowDelegationSchema>;
