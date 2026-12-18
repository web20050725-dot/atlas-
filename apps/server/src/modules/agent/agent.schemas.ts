import { z } from 'zod';

export const conversationCreateSchema = z.object({
  mode: z.enum(['qa', 'action', 'config']),
  channel: z.string().trim().min(1).max(32).default('web'),
  focus: z.record(z.unknown()).optional(),
});
export type ConversationCreateDto = z.infer<typeof conversationCreateSchema>;

export const actionDraftIdSchema = z.string().uuid('草稿 ID 格式不合法');

export const actionDraftAttachmentSchema = z.object({
  fileId: z.string().trim().min(1).max(120),
  filename: z.string().trim().min(1).max(200),
  size: z.number().int().nonnegative().optional(),
  mimeType: z.string().max(120).optional(),
});

export const actionDraftPatchSchema = z
  .object({
    data: z.record(z.unknown()).optional(),
    attachments: z.array(actionDraftAttachmentSchema).max(10).optional(),
  })
  .strict();
export type ActionDraftPatchDto = z.infer<typeof actionDraftPatchSchema>;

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

export const profilePatchSchema = z
  .object({
    industry: z.enum(['manufacturing', 'trading', 'service', 'general']).optional(),
    size: z.string().trim().max(50).optional(),
    departments: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
    priorities: z
      .array(z.enum(['expense_purchase', 'production', 'workorder', 'kb']))
      .max(4)
      .optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export type ProfilePatchDto = z.infer<typeof profilePatchSchema>;

export const guideTaskCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,80}$/, '引导任务编码格式不合法');

export const agentRunsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  mode: z.enum(['qa', 'action', 'config', 'guest']).optional(),
  status: z.enum(['running', 'succeeded', 'degraded', 'failed']).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});
export type AgentRunsQueryDto = z.infer<typeof agentRunsQuerySchema>;

export const runIdSchema = z.string().uuid('运行记录 ID 格式不合法');

export const guestSupportConfigSchema = z
  .object({
    enabled: z.boolean(),
    title: z.string().trim().min(1).max(60),
    welcome: z.string().trim().min(1).max(300),
    rateLimitRpm: z.number().int().min(1).max(120),
    blockedWords: z.array(z.string().trim().min(1).max(50)).max(100),
  })
  .strict();
export type GuestSupportConfigDto = z.infer<typeof guestSupportConfigSchema>;

export const guestAskSchema = z
  .object({
    question: z.string().trim().min(1, '问题不能为空').max(500),
    visitorId: z.string().trim().min(1).max(80).optional(),
  })
  .strict();
export type GuestAskDto = z.infer<typeof guestAskSchema>;

export const floatingBallConfigSchema = z
  .object({
    enabled: z.boolean(),
    label: z.string().trim().min(1).max(20),
    mode: z.enum(['auto', 'qa', 'action', 'config']),
    hiddenPaths: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(120)
          .regex(/^\/[A-Za-z0-9/_-]*$/, '隐藏路径必须以 / 开头且只含字母数字与 / _ -'),
      )
      .max(100),
  })
  .strict();
export type FloatingBallConfigDto = z.infer<typeof floatingBallConfigSchema>;
