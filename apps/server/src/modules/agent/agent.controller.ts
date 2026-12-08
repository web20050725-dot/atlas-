import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import {
  conversationChatSchema,
  conversationCreateSchema,
  usageQuerySchema,
  actionDraftIdSchema,
  profilePatchSchema,
  guideTaskCodeSchema,
  type ConversationChatDto,
  type ConversationCreateDto,
  type UsageQueryDto,
  type ProfilePatchDto,
} from './agent.schemas';
import { ActionService } from './action.service';
import { ConfigAgentService } from './agent.config.service';
import { AgentRepository } from './agent.repository';
import { assertConfigAdmin } from './config.guard';
import { GuideService } from './guide.service';
import { QaService } from './qa.service';

function sse(reply: FastifyReply, event: string, data: unknown): void {
  reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

@Controller('agent')
export class AgentController {
  constructor(
    @Inject(QaService) private readonly qa: QaService,
    @Inject(ActionService) private readonly action: ActionService,
    @Inject(ConfigAgentService) private readonly configAgent: ConfigAgentService,
    @Inject(GuideService) private readonly guides: GuideService,
    @Inject(AgentRepository) private readonly conversations: AgentRepository,
  ) {}

  @Post('conversations')
  @HttpCode(201)
  async createConversation(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(conversationCreateSchema)) body: ConversationCreateDto,
  ) {
    if (body.mode === 'config') assertConfigAdmin(auth);
    return this.qa.createConversation(auth, body);
  }

  @Get('profile')
  async profile(@CurrentAuth() auth: AuthContext) {
    return this.configAgent.getProfile(auth);
  }

  @Patch('profile')
  async updateProfile(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(profilePatchSchema)) body: ProfilePatchDto,
  ) {
    return this.configAgent.updateProfile(auth, body);
  }

  @Get('guide/map')
  async guideMap(@CurrentAuth() auth: AuthContext) {
    return this.guides.getMap(auth);
  }

  @Post('guide/tasks/:code/skip')
  @HttpCode(200)
  async skipGuideTask(
    @CurrentAuth() auth: AuthContext,
    @Param('code', new ZodValidationPipe(guideTaskCodeSchema)) code: string,
  ) {
    return this.guides.skipTask(auth, code);
  }

  @Get('conversations/:id/messages')
  async messages(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.qa.listMessages(auth, id);
  }

  @Post('conversations/:id/chat')
  async chat(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(conversationChatSchema)) body: ConversationChatDto,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const conversation = await this.conversations.findConversation(
      auth.tenant.id,
      auth.user.id,
      id,
    );
    if (!conversation) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '会话不存在', 404);
    }
    const result =
      conversation.mode === 'action'
        ? await this.action.chat(auth, id, body)
        : conversation.mode === 'config'
          ? await this.configAgent.chat(auth, id, body)
          : await this.qa.chat(auth, id, body);
    const accept = request.headers.accept ?? '';
    if (accept.includes('application/json')) {
      return reply.send(result);
    }

    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    sse(reply, 'meta', { conversationId: id, messageId: result.messageId });
    sse(reply, 'delta', { text: result.answer });
    sse(reply, 'done', result);
    reply.raw.end();
    return reply;
  }

  @Post('action-drafts/:id/confirm')
  @HttpCode(200)
  async confirmActionDraft(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ZodValidationPipe(actionDraftIdSchema)) id: string,
  ) {
    return this.action.confirmDraft(auth, id);
  }

  @Get('usage')
  async usage(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(usageQuerySchema)) query: UsageQueryDto,
  ) {
    return this.qa.usage(auth, query);
  }
}
