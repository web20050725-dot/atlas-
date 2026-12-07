import { z } from 'zod';

const uuidSchema = z.string().uuid();

export const channelBindStatusQuerySchema = z.object({
  sessionId: uuidSchema,
});

export const channelBindVerifySchema = z.object({
  sessionId: uuidSchema,
  sessionToken: z.string().trim().min(20).max(256),
  employeeNo: z.string().trim().min(1).max(64),
  phone: z.string().trim().min(3).max(32),
});

export const channelBindCancelSchema = z.object({
  sessionId: uuidSchema,
  sessionToken: z.string().trim().min(20).max(256),
});

export const channelCallbackParamsSchema = z.object({
  channelType: z.enum(['wechat_clawbot', 'openclaw', 'openclaw-weixin', 'clawbot']),
});

export type ChannelBindStatusQuery = z.infer<typeof channelBindStatusQuerySchema>;
export type ChannelBindVerifyInput = z.infer<typeof channelBindVerifySchema>;
export type ChannelBindCancelInput = z.infer<typeof channelBindCancelSchema>;
