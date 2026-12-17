import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { assertPermission } from '../../common/auth/permissions';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Public } from '../../common/auth/public.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { McpAuthGuard, type McpAuthenticatedRequest } from './mcp-auth.guard';
import { McpClientService } from './mcp-client.service';
import { McpKeyService } from './mcp-key.service';
import {
  MCP_DEFAULT_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  McpServerService,
} from './mcp-server.service';
import {
  mcpDiscoverSchema,
  mcpKeyCreateSchema,
  mcpKeyIdSchema,
  type McpDiscoverDto,
  type McpKeyCreateDto,
} from './mcp.schemas';

/**
 * MCP Server 入口：Streamable HTTP（无状态、JSON 响应）。
 * 仅接受 MCP API Key（Authorization: Bearer / X-Mcp-Key），认证后按绑定用户执行。
 */
@Controller('mcp')
export class McpRpcController {
  constructor(@Inject(McpServerService) private readonly server: McpServerService) {}

  @Public()
  @UseGuards(McpAuthGuard)
  @Post('stream')
  async stream(
    @Req() request: McpAuthenticatedRequest,
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const context = request.mcpContext;
    if (!context) {
      reply.code(401).send({ error: { code: 'AUTH_UNAUTHORIZED', message: '缺少 MCP 访问令牌' } });
      return;
    }
    const protocolHeaderRaw = request.headers['mcp-protocol-version'];
    const protocolHeader = Array.isArray(protocolHeaderRaw)
      ? protocolHeaderRaw[0]
      : protocolHeaderRaw;
    const result = await this.server.handle(
      {
        auth: context.auth,
        apiKey: {
          id: context.key.id,
          keyId: context.key.keyId,
          allowedTools: context.key.allowedTools,
        },
        traceId: String(request.id ?? ''),
      },
      body,
      protocolHeader,
    );

    const responseProtocol =
      protocolHeader && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(protocolHeader)
        ? protocolHeader
        : MCP_DEFAULT_PROTOCOL_VERSION;
    reply.header('MCP-Protocol-Version', responseProtocol);
    if (result.body === null) {
      reply.code(result.status).send();
      return;
    }
    reply.code(result.status).type('application/json').send(result.body);
  }

  @Public()
  @UseGuards(McpAuthGuard)
  @Get('stream')
  sseNotSupported(@Res() reply: FastifyReply): void {
    // 无状态 Streamable HTTP 模式不支持服务端主动推送；按 MCP 规范返回 405。
    reply
      .header('Allow', 'POST')
      .code(405)
      .send({
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: 'Atlas MCP 使用无状态 Streamable HTTP，仅支持 POST',
        },
      });
  }
}

/** MCP 管理端：API Key 生命周期与外部 MCP 服务发现（外部服务配置只能走变更集）。 */
@Controller('mcp')
export class McpAdminController {
  constructor(
    @Inject(McpKeyService) private readonly keysService: McpKeyService,
    @Inject(McpClientService) private readonly client: McpClientService,
    @Inject(McpServerService) private readonly server: McpServerService,
  ) {}

  @Get('status')
  status(@CurrentAuth() auth: AuthContext) {
    assertPermission(auth.currentUser, 'mcp:key:read');
    return this.server.status();
  }

  @Get('keys')
  listKeys(@CurrentAuth() auth: AuthContext) {
    return this.keysService.list(auth);
  }

  @Post('keys')
  async createKey(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mcpKeyCreateSchema)) body: McpKeyCreateDto,
  ) {
    return this.keysService.create(auth, body);
  }

  @Post('keys/:id/revoke')
  @HttpCode(200)
  async revokeKey(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ZodValidationPipe(mcpKeyIdSchema)) id: string,
  ) {
    return this.keysService.revoke(auth, id);
  }

  @Get('servers')
  listServers(@CurrentAuth() auth: AuthContext) {
    return this.client.listServers(auth);
  }

  @Post('servers/discover')
  @HttpCode(200)
  async discoverServer(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mcpDiscoverSchema)) body: McpDiscoverDto,
  ) {
    return this.client.discover(auth, body.code);
  }
}
