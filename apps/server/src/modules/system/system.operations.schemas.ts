import { z } from 'zod';

export const importLicenseSchema = z.object({
  licenseKey: z.string().trim().min(1, '请输入授权文件').max(200_000),
});
export type ImportLicenseDto = z.infer<typeof importLicenseSchema>;

export const backupSettingsSchema = z.object({
  schedule: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '备份时间格式应为 HH:mm')
    .default('03:00'),
  retention: z.number().int().min(1).max(365).default(14),
});
export type BackupSettingsDto = z.infer<typeof backupSettingsSchema>;

export const createBackupSchema = z.object({
  note: z.string().trim().max(500).optional(),
});
export type CreateBackupDto = z.infer<typeof createBackupSchema>;

export const restoreBackupSchema = z.object({
  password: z.string().min(1, '请输入当前账号密码').max(200),
});
export type RestoreBackupDto = z.infer<typeof restoreBackupSchema>;

export const upgradeUploadInitSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  totalSize: z
    .number()
    .int()
    .min(1)
    .max(4 * 1024 * 1024 * 1024),
  totalParts: z.number().int().min(1).max(2048),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i, 'SHA-256 应为 64 位十六进制'),
  /** Ed25519 签名，签名对象为小写十六进制 SHA-256 的 UTF-8 字节。 */
  signature: z.string().min(1).max(256),
  version: z.string().trim().min(1).max(64).optional(),
});
export type UpgradeUploadInitDto = z.infer<typeof upgradeUploadInitSchema>;

export const upgradeCompleteSchema = z.object({
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
});
export type UpgradeCompleteDto = z.infer<typeof upgradeCompleteSchema>;

export const upgradeApplySchema = z.object({
  uploadId: z.string().uuid(),
});
export type UpgradeApplyDto = z.infer<typeof upgradeApplySchema>;
