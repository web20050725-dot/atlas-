import { Global, Module } from '@nestjs/common';
import { AesGcmService } from './aes-gcm.service';
import { LoginAttemptService } from './login-attempt.service';
import { PasswordService } from './password.service';

/** 通用安全能力：密码哈希、登录限流、敏感配置加解密。 */
@Global()
@Module({
  providers: [AesGcmService, PasswordService, LoginAttemptService],
  exports: [AesGcmService, PasswordService, LoginAttemptService],
})
export class SecurityModule {}
