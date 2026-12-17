import { z } from 'zod';

const uuidSchema = z.string().uuid();

export const mcpKeyCreateSchema = z
  .object({
    name: z.string().trim().min(1, '请输入密钥名称').max(80),
    /** 绑定的真实用户；不传默认绑定当前登录用户。仅配置管理员可绑定他人。 */
    userId: uuidSchema.optional(),
    allowedTools: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
    rateLimitRpm: z.number().int().min(1).max(6000).optional(),
    expiresAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export type McpKeyCreateDto = z.infer<typeof mcpKeyCreateSchema>;

export const mcpKeyIdSchema = uuidSchema;

export const mcpServerCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, '服务编码仅支持小写字母、数字与下划线');

export const mcpDiscoverSchema = z
  .object({
    code: mcpServerCodeSchema,
  })
  .strict();

export type McpDiscoverDto = z.infer<typeof mcpDiscoverSchema>;

/** JSON-RPC 2.0 请求信封（Streamable HTTP POST body）。 */
export const mcpRpcEnvelopeSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
    id: z.union([z.string(), z.number(), z.null()]).optional(),
    method: z.string().min(1),
    params: z.unknown().optional(),
  })
  .strict();

export type McpRpcEnvelope = z.infer<typeof mcpRpcEnvelopeSchema>;
