import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { AgentRuntimeRepository } from './agent-runtime.repository';
import { assertConfigAdmin } from './config.guard';

export interface FloatingBallConfig {
  enabled: boolean;
  label: string;
  mode: 'auto' | 'qa' | 'action' | 'config';
  hiddenPaths: string[];
}

const DEFAULT_FLOATING_BALL: FloatingBallConfig = {
  enabled: false,
  label: 'AI 助手',
  mode: 'auto',
  hiddenPaths: [],
};

const FLOATING_BALL_CATEGORY = 'agent';
const FLOATING_BALL_KEY = 'floating_ball';

function sanitizeConfig(value: Record<string, unknown> | null): FloatingBallConfig {
  if (!value) return { ...DEFAULT_FLOATING_BALL, hiddenPaths: [] };
  const mode = value.mode;
  const hiddenPaths = Array.isArray(value.hiddenPaths)
    ? value.hiddenPaths
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.startsWith('/'))
        .slice(0, 100)
    : [];
  return {
    enabled: value.enabled === true,
    label:
      typeof value.label === 'string' && value.label.trim()
        ? value.label.trim().slice(0, 20)
        : DEFAULT_FLOATING_BALL.label,
    mode: mode === 'qa' || mode === 'action' || mode === 'config' ? mode : 'auto',
    hiddenPaths,
  };
}

/** WP-29：电脑端全局 AI 悬浮球配置（存 system_settings category=agent key=floating_ball）。 */
@Injectable()
export class AgentUiService {
  constructor(
    @Inject(AgentRuntimeRepository) private readonly repository: AgentRuntimeRepository,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async getFloatingBall(auth: AuthContext): Promise<FloatingBallConfig> {
    const stored = await this.repository.getSetting(
      auth.tenant.id,
      FLOATING_BALL_CATEGORY,
      FLOATING_BALL_KEY,
    );
    return sanitizeConfig(stored);
  }

  async updateFloatingBall(
    auth: AuthContext,
    input: FloatingBallConfig,
  ): Promise<FloatingBallConfig> {
    assertConfigAdmin(auth);
    const config: FloatingBallConfig = {
      enabled: input.enabled,
      label: input.label.trim() || DEFAULT_FLOATING_BALL.label,
      mode: input.mode,
      hiddenPaths: [...new Set(input.hiddenPaths.map((item) => item.trim()).filter(Boolean))],
    };
    await this.repository.upsertSetting(
      auth.tenant.id,
      FLOATING_BALL_CATEGORY,
      FLOATING_BALL_KEY,
      { ...config },
      auth.user.id,
    );
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'agent.floating_ball.update',
      targetType: 'system_setting',
      targetId: 'agent:floating_ball',
      detail: { ...config },
      result: 'ok',
      ip: auth.session.ip,
    });
    return config;
  }
}