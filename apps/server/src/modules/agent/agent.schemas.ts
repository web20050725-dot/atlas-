import { z } from 'zod';

export const conversationCreateSchema = z.object({
  mode: z.enum(['qa', 'action', 'config']),
  channel: z.string().trim().min(1).max(32).default('web'),
  focus: z.record(z.unknown()).optional(),
});
export type ConversationCreateDto = z.infer<typeof conversationCreateSchema>;

export const actionDraftIdSchema = z.string().uuid('草稿 ID 格式不合法');

export const conversationChatSchema = z.object({
  content: z.string().trim().min(1, '消息不能为空').max(2_000),
  focus: z.record(z.unknown()).optional(),
});
export type ConversationChatDto = z.infer<typeof conversationChatSchema>;

export const usageQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  mode: z.enum(['qa', 'action', 'config', 'embedding', 'model_test']).optional(),
});
export type UsageQueryDto = z.infer<typeof usageQuerySchema>;
