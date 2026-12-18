import { z } from 'zod';
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNEL_TYPES,
  type NotificationChannelType,
} from './notification.types';

export const notificationListQuerySchema = z.object({
  unreadOnly: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  category: z.enum(NOTIFICATION_CATEGORIES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const timeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间必须是 HH:mm');

export const notificationPreferenceSchema = z
  .object({
    channelPriority: z
      .array(z.enum(NOTIFICATION_CHANNEL_TYPES))
      .min(1)
      .max(NOTIFICATION_CHANNEL_TYPES.length)
      .optional(),
    dndEnabled: z.boolean().optional(),
    dndStart: timeSchema.optional(),
    dndEnd: timeSchema.optional(),
    guidePush: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: '至少提交一个偏好字段',
    path: [],
  });

export type NotificationListQueryInput = z.infer<typeof notificationListQuerySchema>;

export const robotDeliveryQuerySchema = z.object({
  robotCode: z.string().trim().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type RobotDeliveryQueryInput = z.infer<typeof robotDeliveryQuerySchema>;
export type NotificationPreferenceInput = z.infer<typeof notificationPreferenceSchema> & {
  channelPriority?: NotificationChannelType[];
};
