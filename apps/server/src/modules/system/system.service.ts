import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { AuditService } from '../audit/audit.service';
import { ModelService } from '../agent/model.service';
import { KbService } from '../kb/kb.service';
import type { AuthContext, LoginContext } from '../auth/auth.types';
import { AuthRepository } from '../auth/auth.repository';
import { PasswordService } from '../../common/security/password.service';
import { SystemRepository } from './system.repository';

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
    @Inject(SystemRepository) private readonly systemRepository: SystemRepository,
    @Inject(ModelService) private readonly model: ModelService,
    @Inject(KbService) private readonly kb: KbService,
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

  async getSettings(auth: AuthContext, category: string): Promise<unknown> {
    this.assertConfigAdmin(auth);
    if (category === 'model') {
      return { category, values: await this.model.getSettings(auth.tenant.id) };
    }
    const items = await this.systemRepository.listCategory(auth.tenant.id, category);
    const values = Object.fromEntries(items.map((item) => [item.key, item.value]));
    // 租户名称是实例身份而非可编辑键值，直接由 tenants 表补齐，前端设置页据此展示
    if (category === 'general') {
      values.tenantName = auth.tenant.name;
    }
    return { category, values };
  }

  async updateModelSettings(
    auth: AuthContext,
    input: {
      baseUrl: string;
      chatModel: string;
      embeddingModel?: string | null;
      embeddingDim?: number | null;
      timeoutMs?: number;
      apiKey?: string | null;
      preset?: string | null;
      maxRetries?: number;
      backupBaseUrl?: string | null;
      backupChatModel?: string | null;
      backupTimeoutMs?: number;
      backupApiKey?: string | null;
    },
  ): Promise<{ settings: unknown; embeddingChanged: boolean; reembedQueued: boolean }> {
    this.assertConfigAdmin(auth);
    const result = await this.model.saveConfig(auth.tenant.id, auth.user.id, input);
    const reembedQueued = result.embeddingChanged
      ? await this.kb.requestReembed(auth.tenant.id)
      : false;
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'system.settings.model.update',
      targetType: 'system_setting',
      targetId: 'model:gateway',
      detail: {
        baseUrl: input.baseUrl,
        chatModel: input.chatModel,
        embeddingModel: input.embeddingModel,
        embeddingDim: input.embeddingDim,
        preset: input.preset,
        maxRetries: input.maxRetries,
        backupBaseUrl: input.backupBaseUrl,
        backupChatModel: input.backupChatModel,
        apiKeyChanged: input.apiKey !== undefined,
        backupApiKeyChanged: input.backupApiKey !== undefined,
      },
      result: 'ok',
      ip: auth.session.ip,
    });
    return {
      settings: result.settings,
      embeddingChanged: result.embeddingChanged,
      reembedQueued,
    };
  }

  async testModel(
    auth: AuthContext,
    input?: {
      baseUrl: string;
      chatModel: string;
      timeoutMs?: number;
      apiKey?: string | null;
    },
  ): Promise<{ ok: boolean; latencyMs: number; model?: string; message: string }> {
    this.assertConfigAdmin(auth);
    return this.model.testConnection(auth.tenant.id, auth.user.id, input);
  }

  private assertConfigAdmin(auth: AuthContext): void {
    if (!auth.currentUser.isConfigAdmin && !auth.currentUser.permissions.includes('*')) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅配置管理员可管理模型网关设置', 403);
    }
  }
}
