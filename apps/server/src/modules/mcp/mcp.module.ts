import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { FlowModule } from '../flow/flow.module';
import { IamModule } from '../iam/iam.module';
import { KbModule } from '../kb/kb.module';
import { MetaModule } from '../meta/meta.module';
import { PluginModule } from '../plugin/plugin.module';
import { RecordModule } from '../record/record.module';
import { ReportModule } from '../report/report.module';
import { McpAuthGuard } from './mcp-auth.guard';
import { McpClientService } from './mcp-client.service';
import { McpKeyService } from './mcp-key.service';
import { McpRateLimiterService } from './mcp-rate-limiter.service';
import { McpServerService } from './mcp-server.service';
import { McpToolsService } from './mcp-tools.service';
import { McpAdminController, McpRpcController } from './mcp.controller';

/**
 * 双向 MCP 协议网关（WP-28）：
 * - Server：绑定真实用户的 API Key，Streamable HTTP JSON-RPC，复用业务服务的数据范围与审计；
 * - Client：外部 MCP 服务由变更集注册，出站经 SSRF 守卫，按需 load_tools 接入 action 智能体。
 */
@Module({
  imports: [
    AuditModule,
    AuthModule,
    FlowModule,
    IamModule,
    KbModule,
    MetaModule,
    PluginModule,
    RecordModule,
    ReportModule,
  ],
  controllers: [McpRpcController, McpAdminController],
  providers: [
    McpAuthGuard,
    McpClientService,
    McpKeyService,
    McpRateLimiterService,
    McpServerService,
    McpToolsService,
  ],
  exports: [McpClientService, McpRateLimiterService, McpServerService, McpToolsService],
})
export class McpModule {}
