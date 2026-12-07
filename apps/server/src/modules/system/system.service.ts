import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { AuditService } from '../audit/audit.service';
import { AuthRepository } from '../auth/auth.repository';
import { PasswordService } from '../../common/security/password.service';
import type { LoginContext } from '../auth/auth.types';

export interface BootstrapInput {
  companyName: string;
  adminUsername: string;
  adminName?: string;
  adminPassword: string;
}

@Injectable()
export class SystemService {
  constructor(
    @Inject(AuthRepository) private readonly authRepository: AuthRepository,
    @Inject(PasswordService) private readonly passwordService: PasswordService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async getBootstrapStatus(): Promise<{ initialized: boolean }> {
    const state = await this.authRepository.getBootstrapState();
    return { initialized: state.initialized };
  }

  async bootstrap(input: BootstrapInput, context: LoginContext): Promise<{ initialized: true }> {
    const state = await this.authRepository.getBootstrapState();
    if (state.initialized) {
      throw new AppException(ERROR_CODES.CONFLICT, '系统已完成初始化', 409);
    }

    this.passwordService.assertStrong(input.adminPassword, input.adminUsername);
    const passwordHash = await this.passwordService.hash(input.adminPassword);
    const created = await this.authRepository.createInitialTenant({
      companyName: input.companyName,
      adminUsername: input.adminUsername,
      adminName: input.adminName?.trim() || input.adminUsername,
      adminPasswordHash: passwordHash,
    });
    if (!created) {
      throw new AppException(ERROR_CODES.CONFLICT, '系统已完成初始化', 409);
    }

    await this.audit.tryRecord({
      tenantId: created.tenantId,
      userId: created.adminUserId,
      channel: 'web',
      action: 'system.bootstrap',
      targetType: 'tenant',
      targetId: created.tenantId,
      detail: { companyName: input.companyName, adminUsername: input.adminUsername },
      result: 'ok',
      ip: context.ip,
      traceId: context.traceId,
    });

    return { initialized: true };
  }
}
