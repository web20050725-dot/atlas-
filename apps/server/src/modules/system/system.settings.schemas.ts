import { z } from 'zod';

export const modelSettingsSchema = z.object({
  baseUrl: z.string().trim().url('baseUrl 必须是合法 URL').max(500),
  chatModel: z.string().trim().min(1).max(200),
  embeddingModel: z.string().trim().min(1).max(200).nullable().optional(),
  embeddingDim: z.number().int().min(1).max(4_000).nullable().optional(),
  timeoutMs: z.number().int().min(1_000).max(120_000).optional(),
  apiKey: z.string().max(500).nullable().optional(),
});
export type ModelSettingsDto = z.infer<typeof modelSettingsSchema>;
