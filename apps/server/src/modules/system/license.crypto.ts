import {
  createHash,
  createPublicKey,
  verify as verifySignature,
  type KeyObject,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname, networkInterfaces, platform, arch } from 'node:os';
import { z } from 'zod';
import { AppException, ERROR_CODES } from '@atlas/shared-types';

/**
 * Atlas 官方离线授权公钥（Ed25519，raw 32 bytes Base64）。
 *
 * 私钥只存在于授权签发机，不进入仓库、构建产物或运行环境。
 * 公钥在编译期固化，避免通过环境变量替换绕过离线授权校验。
 */
export const ATLAS_LICENSE_PUBLIC_KEY = 'b48WkoVhyQw3t+U3rZgjYMW4idBmhIiKZ/valSkoO8Q=';

export const LICENSE_PUBLIC_KEY_TOKEN = 'ATLAS_LICENSE_PUBLIC_KEY';

export const licensePayloadSchema = z.object({
  version: z.literal(1),
  customerName: z.string().trim().min(1).max(200),
  maxActiveUsers: z.number().int().min(1).max(1_000_000),
  enabledModules: z.array(z.string().trim().min(1).max(64)).max(100),
  expiresAt: z.string().datetime({ offset: true }),
  issuedAt: z.string().datetime({ offset: true }).optional(),
  machineFingerprint: z.string().trim().min(8).max(128).optional(),
});

export type LicensePayload = z.infer<typeof licensePayloadSchema>;

export interface ParsedLicense {
  /** 授权文件原文（Base64），用于审计与重新校验。 */
  licenseKey: string;
  payload: LicensePayload;
  signature: string;
}

export interface LicenseStatus {
  mode: 'trial' | 'licensed' | 'grace' | 'expired';
  customerName: string | null;
  maxActiveUsers: number;
  activeHumanUsers: number;
  enabledModules: string[];
  expiresAt: string | null;
  trialEndsAt: string | null;
  graceEndsAt: string | null;
  daysRemaining: number;
  expiringSoon: boolean;
  canWrite: boolean;
  canAddUsers: boolean;
  machineFingerprint: string;
  licenseInstalledAt: string | null;
}

/** 稳定序列化：对象键递归排序，数组保持顺序，授权签名与校验共用同一算法。 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
    .join(',')}}`;
}

function ed25519PublicKey(publicKeyBase64: string): KeyObject {
  const raw = Buffer.from(publicKeyBase64, 'base64');
  if (raw.length !== 32) {
    throw new AppException(ERROR_CODES.SYS_LICENSE_INVALID, '授权公钥格式非法', 500);
  }
  // Ed25519 SubjectPublicKeyInfo 前缀；raw 32 字节公钥可直接拼成 DER。
  const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]);
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

export function verifyLicenseSignature(
  payload: LicensePayload,
  signatureBase64: string,
  publicKeyBase64 = ATLAS_LICENSE_PUBLIC_KEY,
): boolean {
  return verifyDetachedSignature(
    Buffer.from(canonicalize(payload), 'utf8'),
    signatureBase64,
    publicKeyBase64,
  );
}

/** 通用 Ed25519 detached 验签；升级包签名对象是 SHA-256 十六进制字符串的 UTF-8 字节。 */
export function verifyDetachedSignature(
  message: Buffer,
  signatureBase64: string,
  publicKeyBase64 = ATLAS_LICENSE_PUBLIC_KEY,
): boolean {
  try {
    const signature = Buffer.from(signatureBase64, 'base64');
    if (signature.length !== 64) return false;
    return verifySignature(null, message, ed25519PublicKey(publicKeyBase64), signature);
  } catch {
    return false;
  }
}

export function parseLicenseFile(
  licenseKey: string,
  publicKeyBase64 = ATLAS_LICENSE_PUBLIC_KEY,
): ParsedLicense {
  const normalized = licenseKey.replace(/\s+/g, '');
  let decoded: string;
  try {
    decoded = Buffer.from(normalized, 'base64').toString('utf8');
  } catch {
    throw new AppException(ERROR_CODES.SYS_LICENSE_INVALID, '授权文件不是合法的 Base64', 400);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(decoded);
  } catch {
    throw new AppException(ERROR_CODES.SYS_LICENSE_INVALID, '授权文件不是合法的 JSON', 400);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppException(ERROR_CODES.SYS_LICENSE_INVALID, '授权文件结构非法', 400);
  }

  const { signature, ...payloadRaw } = raw as Record<string, unknown>;
  if (typeof signature !== 'string' || signature.length === 0) {
    throw new AppException(ERROR_CODES.SYS_LICENSE_INVALID, '授权文件缺少签名', 400);
  }
  const parsed = licensePayloadSchema.safeParse(payloadRaw);
  if (!parsed.success) {
    throw new AppException(ERROR_CODES.SYS_LICENSE_INVALID, '授权字段校验失败', 400, {
      issues: parsed.error.issues.map((issue) => issue.path.join('.')),
    });
  }
  if (!verifyLicenseSignature(parsed.data, signature, publicKeyBase64)) {
    throw new AppException(ERROR_CODES.SYS_LICENSE_INVALID, '授权签名校验失败', 400);
  }
  return { licenseKey: normalized, payload: parsed.data, signature };
}

/**
 * 机器指纹容忍单配件更换：优先使用安装脚本写入的稳定指纹；
 * 缺省时使用 machine-id（Linux）或主机名 + 第一块非虚拟网卡 MAC。
 */
export function machineFingerprint(): string {
  const configured = process.env.ATLAS_MACHINE_FINGERPRINT?.trim();
  if (configured) return configured;

  const parts: string[] = [platform(), arch()];
  try {
    const machineId = readFileSync('/etc/machine-id', 'utf8').trim();
    if (machineId) parts.push(machineId);
  } catch {
    // 非 Linux 或容器无 machine-id 时使用主机名与 MAC 兜底。
  }
  parts.push(hostname());
  const macs = Object.values(networkInterfaces())
    .flat()
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .filter((item) => !item.internal && item.mac && item.mac !== '00:00:00:00:00:00')
    .map((item) => item.mac)
    .sort();
  if (macs[0]) parts.push(macs[0]);
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

export function daysBetween(from: Date, to: Date): number {
  return Math.ceil((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1_000));
}
