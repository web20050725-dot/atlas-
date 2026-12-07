import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { env } from '../config/env';

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const HKDF_SALT = Buffer.from('atlas-master-key-v1', 'utf8');
const HKDF_INFO = Buffer.from('atlas:aes-256-gcm', 'utf8');

/**
 * 敏感配置列加密（15-安全规范 §2.2）。
 * 密文格式：v1:<12字节 iv base64>:<16字节 tag base64>:<密文 base64>。
 */
@Injectable()
export class AesGcmService {
  private readonly key: Buffer | null;

  constructor(@Optional() masterKey: string | undefined = env.ATLAS_MASTER_KEY) {
    this.key = masterKey
      ? Buffer.from(hkdfSync('sha256', masterKey, HKDF_SALT, HKDF_INFO, KEY_BYTES))
      : null;
  }

  encrypt(plaintext: string): string {
    const key = this.requireKey();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      VERSION,
      iv.toString('base64'),
      tag.toString('base64'),
      ciphertext.toString('base64'),
    ].join(':');
  }

  decrypt(payload: string): string {
    const key = this.requireKey();
    const parts = payload.split(':');
    if (parts.length !== 4 || parts[0] !== VERSION) {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '密文格式不合法', 500);
    }

    const [, ivPart, tagPart, ciphertextPart] = parts;
    const iv = Buffer.from(ivPart ?? '', 'base64');
    const tag = Buffer.from(tagPart ?? '', 'base64');
    const ciphertext = Buffer.from(ciphertextPart ?? '', 'base64');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '密文格式不合法', 500);
    }

    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '密文校验失败', 500);
    }
  }

  private requireKey(): Buffer {
    if (!this.key) {
      throw new AppException(
        ERROR_CODES.INTERNAL_ERROR,
        '未配置 ATLAS_MASTER_KEY，无法加解密敏感配置',
        500,
      );
    }
    return this.key;
  }
}
