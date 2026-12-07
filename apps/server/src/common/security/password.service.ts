import { Injectable } from '@nestjs/common';
import { argon2id, hash as argonHash, verify as argonVerify } from 'argon2';
import { AppException, ERROR_CODES } from '@atlas/shared-types';

/**
 * 15-安全规范 §1 固定的 argon2id 参数。
 * 参数集中在此处，避免各模块各自调节导致安全基线漂移。
 */
export const ARGON2_OPTIONS = {
  type: argon2id,
  memoryCost: 64 * 1024,
  timeCost: 3,
  parallelism: 1,
} as const;

const PASSWORD_MIN_LENGTH = 10;
const UPPERCASE = /[A-Z]/;
const LOWERCASE = /[a-z]/;
const DIGIT = /[0-9]/;

@Injectable()
export class PasswordService {
  async hash(password: string): Promise<string> {
    return argonHash(password, ARGON2_OPTIONS);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await argonVerify(passwordHash, password);
    } catch {
      return false;
    }
  }

  /** 密码强度校验；错误通过统一 AppException 返回字段级信息。 */
  assertStrong(password: string, username?: string): void {
    const violations: string[] = [];
    if (password.length < PASSWORD_MIN_LENGTH) {
      violations.push(`密码长度至少 ${PASSWORD_MIN_LENGTH} 位`);
    }
    if (!UPPERCASE.test(password)) {
      violations.push('密码必须包含大写字母');
    }
    if (!LOWERCASE.test(password)) {
      violations.push('密码必须包含小写字母');
    }
    if (!DIGIT.test(password)) {
      violations.push('密码必须包含数字');
    }
    if (username && password.toLowerCase() === username.toLowerCase()) {
      violations.push('密码不能与账号相同');
    }

    if (violations.length > 0) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '密码不符合安全要求',
        400,
        violations.map((message) => ({ field: 'password', message })),
      );
    }
  }
}
