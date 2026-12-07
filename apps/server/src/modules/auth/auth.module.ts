import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from '../../common/auth/auth.guard';
import { AuditModule } from '../audit/audit.module';
import { IamModule } from '../iam/iam.module';
import { AuthController } from './auth.controller';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { MeController } from './me.controller';

@Module({
  imports: [AuditModule, IamModule],
  controllers: [AuthController, MeController],
  providers: [
    AuthRepository,
    AuthService,
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
  ],
  exports: [AuthRepository, AuthService],
})
export class AuthModule {}
