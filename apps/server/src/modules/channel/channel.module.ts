import { Module } from '@nestjs/common';
import { env } from '../../common/config/env';
import { AgentModule } from '../agent/agent.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { FlowModule } from '../flow/flow.module';
import { ChannelController } from './channel.controller';
import { ChannelLinkService } from './channel-link.service';
import { ChannelRepository } from './channel.repository';
import { ChannelService } from './channel.service';
import {
  CHANNEL_ADAPTERS,
  CHANNEL_CONFIG,
  OPENCLAW_GATEWAY,
  type ChannelConfig,
} from './channel.types';
import { OpenClawChannelAdapter } from './openclaw/openclaw.adapter';
import { OpenClawGatewayService } from './openclaw/openclaw.gateway';

@Module({
  imports: [AgentModule, AuthModule, FlowModule, AuditModule],
  controllers: [ChannelController],
  providers: [
    {
      provide: CHANNEL_CONFIG,
      useFactory: (): ChannelConfig => ({
        gatewayUrl: env.OPENCLAW_GATEWAY_URL,
        gatewayToken: env.OPENCLAW_GATEWAY_TOKEN,
        openclawChannel: env.OPENCLAW_WEIXIN_CHANNEL,
        openclawAccountId: env.OPENCLAW_WEIXIN_ACCOUNT_ID,
        callbackSecret: env.OPENCLAW_CALLBACK_SECRET,
        publicBaseUrl: env.ATLAS_PUBLIC_BASE_URL,
        h5BaseUrl: env.ATLAS_H5_BASE_URL,
        bindTtlMs: 30 * 60 * 1000,
        loginTtlMs: 5 * 60 * 1000,
        pendingActionTtlMs: 30 * 60 * 1000,
        deepLinkTtlMs: 5 * 60 * 1000,
      }),
    },
    OpenClawGatewayService,
    {
      provide: OPENCLAW_GATEWAY,
      useExisting: OpenClawGatewayService,
    },
    ChannelRepository,
    ChannelLinkService,
    ChannelService,
    OpenClawChannelAdapter,
    {
      provide: CHANNEL_ADAPTERS,
      useFactory: (adapter: OpenClawChannelAdapter) => [adapter],
      inject: [OpenClawChannelAdapter],
    },
  ],
  exports: [CHANNEL_ADAPTERS, OPENCLAW_GATEWAY, CHANNEL_CONFIG],
})
export class ChannelModule {}
