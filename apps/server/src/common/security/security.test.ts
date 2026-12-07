import { describe, expect, it } from 'vitest';
import { AppException } from '@atlas/shared-types';
import { AesGcmService } from './aes-gcm.service';
import { PasswordService } from './password.service';
import { LoginAttemptService } from './login-attempt.service';
import { parseCookieHeader, serializeCookie } from '../http/cookies';

describe('AesGcmService', () => {
  const service = new AesGcmService('unit-test-master-key-0123456789');

  it('使用 AES-256-GCM 往返加解密并生成版本化密文', () => {
    const ciphertext = service.encrypt('openclaw-secret');
    expect(ciphertext.startsWith('v1:')).toBe(true);
    expect(ciphertext.split(':')).toHaveLength(4);
    expect(service.decrypt(ciphertext)).toBe('openclaw-secret');
  });

  it('密文被篡改时拒绝解密', () => {
    const ciphertext = service.encrypt('sensitive');
    const parts = ciphertext.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${Buffer.from('bad').toString('base64')}`;
    expect(() => service.decrypt(tampered)).toThrow(AppException);
  });

  it('缺少 ATLAS_MASTER_KEY 时拒绝加密', () => {
    const noKey = new AesGcmService(undefined);
    expect(() => noKey.encrypt('x')).toThrow(AppException);
  });
});

describe('PasswordService', () => {
  const service = new PasswordService();

  it('使用 argon2id 哈希并校验密码', async () => {
    const hash = await service.hash('Atlas12345');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await service.verify(hash, 'Atlas12345')).toBe(true);
    expect(await service.verify(hash, 'Atlas12346')).toBe(false);
  });

  it('拒绝弱密码', () => {
    expect(() => service.assertStrong('short', 'admin')).toThrow(AppException);
    expect(() => service.assertStrong('alllowercase1', 'admin')).toThrow(AppException);
    expect(() => service.assertStrong('Admin12345', 'admin12345')).toThrow(AppException);
    expect(() => service.assertStrong('Atlas12345', 'admin')).not.toThrow();
  });
});

describe('cookie helpers', () => {
  it('解析和序列化 Cookie', () => {
    expect(parseCookieHeader('atlas_sid=abc; atlas_csrf=a%20b')).toEqual({
      atlas_sid: 'abc',
      atlas_csrf: 'a b',
    });
    expect(
      serializeCookie('atlas_sid', 'abc', {
        httpOnly: true,
        sameSite: 'Lax',
        maxAgeSeconds: 60,
      }),
    ).toBe('atlas_sid=abc; Path=/; Max-Age=60; HttpOnly; SameSite=Lax');
  });
});

describe('LoginAttemptService', () => {
  it('同一账号连续失败 5 次后锁定', async () => {
    const service = new LoginAttemptService();
    for (let index = 0; index < 5; index += 1) {
      await service.recordFailure('10.0.0.1', 'locked-user');
    }
    await expect(service.assertAllowed('10.0.0.1', 'locked-user')).rejects.toMatchObject({
      code: 'AUTH_RATE_LIMITED',
    });
  });

  it('同一 IP 5 分钟失败 10 次后限流', async () => {
    const service = new LoginAttemptService();
    for (let index = 0; index < 10; index += 1) {
      await service.recordFailure('10.0.0.2', `user-${index}`);
    }
    await expect(service.assertAllowed('10.0.0.2', 'fresh-user')).rejects.toMatchObject({
      code: 'AUTH_RATE_LIMITED',
    });
  });

  it('登录成功后清除账号失败计数', async () => {
    const service = new LoginAttemptService();
    await service.recordFailure('10.0.0.3', 'reset-user');
    await service.recordSuccess('reset-user');
    await expect(service.assertAllowed('10.0.0.3', 'reset-user')).resolves.toBeUndefined();
  });
});
