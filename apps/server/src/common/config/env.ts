import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  APP_VERSION: z.string().default('0.1.0'),
  DATABASE_URL: z.string().min(1).optional(),
  DATABASE_MIGRATION_URL: z.string().min(1).optional(),
  REDIS_URL: z.string().min(1).optional(),
  /** 由安装脚本生成的高熵主密钥；仅用于派生 AES-256-GCM 数据密钥。 */
  ATLAS_MASTER_KEY: z.string().min(16).optional(),
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('atlas'),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  /** 私有化部署的 atlas-pdf 隔离渲染服务；未配置时 PDF 打印返回 503。 */
  PDF_RENDER_URL: z.string().url().optional(),
  /** OpenClaw Gateway 内网地址；未配置时 OpenClaw 微信通道禁用，站内通知不受影响。 */
  OPENCLAW_GATEWAY_URL: z.string().url().optional(),
  /** OpenClaw Gateway 操作员 token，只在服务端使用，不返回前端、不写日志。 */
  OPENCLAW_GATEWAY_TOKEN: z.string().min(1).optional(),
  /** OpenClaw 微信渠道 id；插件 id 为 openclaw-weixin，兼容 weixin/wechat 别名。 */
  OPENCLAW_WEIXIN_CHANNEL: z.string().default('openclaw-weixin'),
  /** OpenClaw 微信默认账户 id；多账户时由适配层传入具体账户。 */
  OPENCLAW_WEIXIN_ACCOUNT_ID: z.string().default('default'),
  /** OpenClaw 回调共享密钥；仅内网回调使用，HMAC-SHA256 + 5 分钟时间窗。 */
  OPENCLAW_CALLBACK_SECRET: z.string().min(16).optional(),
  /** Atlas 对外基地址，用于生成通知与 H5 短链。 */
  ATLAS_PUBLIC_BASE_URL: z.string().url().default('http://localhost:3000'),
  /** 生产默认 Secure Cookie；仅纯内网 HTTP 首次安装可显式设为 false。 */
  ATLAS_COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  /** H5 详情页基地址；短链解析成功后跳转至此。 */
  ATLAS_H5_BASE_URL: z.string().url().default('http://localhost:5174/h5'),
  /** 备份归档目录；默认 ./data/backups，生产应放在独立数据盘。 */
  ATLAS_BACKUP_DIR: z.string().min(1).optional(),
  /** 在线升级包暂存目录；只允许 atlas-upgrader 读取，不进入业务桶。 */
  ATLAS_UPGRADE_DIR: z.string().min(1).optional(),
  /** 宿主机升级代理 Unix Socket；严禁通过 docker.sock 直连。 */
  ATLAS_UPGRADER_SOCKET: z.string().min(1).default('/run/atlas-upgrader.sock'),
  /** 升级包 Ed25519 公钥；缺省使用 Atlas 官方公钥。 */
  ATLAS_UPGRADE_PUBLIC_KEY: z.string().min(1).optional(),
});

export type Env = z.infer<typeof envSchema>;

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  throw new Error(`环境变量校验失败: ${parsed.error.message}`);
}

export const env: Env = parsed.data;
