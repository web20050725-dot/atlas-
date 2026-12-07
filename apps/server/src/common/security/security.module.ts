import { Global, Module } from '@nestjs/common';
import { AesGcmService } from './aes-gcm.service';
import { LoginAttemptService } from './login-attempt.service';
import { PasswordService } from './password.service';
import { PermissionCacheService } from './permission-cache.service';

/** 通用安全能力：密码哈希、登录限流、敏感配置加解密、权限快照缓存。 */
@Global()
@Module({
  providers: [AesGcmService, PasswordService, LoginAttemptService, PermissionCacheService],
  exports: [AesGcmService, PasswordService, LoginAttemptService, PermissionCacheService],
})
export class SecurityModule {}
