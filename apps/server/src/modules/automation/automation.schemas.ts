import { z } from 'zod';

export const automationListQuerySchema = z.object({
  triggerType: z.string().trim().max(64).optional(),
});

export const runListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const retryRunSchema = z.object({}).default({});

export type AutomationListQueryInput = z.infer<typeof automationListQuerySchema>;
export type RunListQueryInput = z.infer<typeof runListQuerySchema>;
