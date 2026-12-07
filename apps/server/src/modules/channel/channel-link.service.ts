import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import type { AuthContext } from '../auth/auth.types';
import { AuthService } from '../auth/auth.service';
import {
  CHANNEL_CONFIG,
  type ChannelConfig,
  type ChannelDeepLinkTarget,
  type ChannelLinkResult,
} from './channel.types';
import { ChannelRepository, hashChannelToken, newChannelToken } from './channel.repository';

const TARGET_PATH: Record<ChannelDeepLinkTarget['targetType'], string> = {
  task: 'task',
  record: 'record',
  changeset: 'changeset',
  guide: 'guide',
  automation: 'automation',
};

@Injectable()
export class ChannelLinkService {
  constructor(
    @Inject(CHANNEL_CONFIG) private readonly config: ChannelConfig,
    @Inject(ChannelRepository) private readonly repository: ChannelRepository,
    @Inject(AuthService) private readonly authService: AuthService,
  ) {}

  async create(
    tenantId: string,
    userId: string,
    target: ChannelDeepLinkTarget,
  ): Promise<ChannelLinkResult> {
    if (!target.id?.trim()) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '短链目标不能为空', 400);
    }
    const token = newChannelToken();
    const expiresAt = new Date(Date.now() + this.config.deepLinkTtlMs);
    await this.repository.createDeepLink({
      tenantId,
      userId,
      tokenHash: hashChannelToken(token),
      target,
      expiresAt,
    });
    return {
      token,
      url: `${this.config.publicBaseUrl.replace(/\/$/, '')}/api/v1/channels/h5/${token}`,
      expiresAt,
    };
  }

  /**
   * 一次性短链换取 H5 会话并返回跳转地址。
   *
   * 链接本身不携带长期 token；首次点击后即失效，后续页面使用统一 cookie。
   */
  async resolve(
    token: string,
    context: { ip?: string; deviceInfo?: string; traceId?: string },
  ): Promise<{
    auth: AuthContext;
    sessionToken: string;
    csrfToken: string;
    redirectUrl: string;
  }> {
    const record = await this.repository.consumeDeepLink(hashChannelToken(token));
    if (!record) {
      throw new AppException(ERROR_CODES.CHAN_DEEP_LINK_INVALID, '链接已失效或已被使用', 410);
    }
    const issued = await this.authService.issueH5Session(record.tenantId, record.userId, context);
    const base = this.config.h5BaseUrl.replace(/\/$/, '');
    const query = new URLSearchParams({
      targetType: TARGET_PATH[record.targetType as ChannelDeepLinkTarget['targetType']] ?? 'record',
      targetId: record.targetId,
    });
    return {
      ...issued,
      redirectUrl: `${base}/#/open?${query.toString()}`,
    };
  }
}
