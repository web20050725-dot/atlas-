import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import {
  conversationChatSchema,
  conversationCreateSchema,
  usageQuerySchema,
  type ConversationChatDto,
  type ConversationCreateDto,
  type UsageQueryDto,
} from './agent.schemas';
import { QaService } from './qa.service';

function sse(reply: FastifyReply, event: string, data: unknown): void {
  reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

@Controller('agent')
export class AgentController {
  constructor(@Inject(QaService) private readonly qa: QaService) {}

  @Post('conversations')
  @HttpCode(201)
  async createConversation(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(conversationCreateSchema)) body: ConversationCreateDto,
  ) {
    return this.qa.createConversation(auth, body);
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
    const result = await this.qa.chat(auth, id, body);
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

  @Get('usage')
  async usage(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(usageQuerySchema)) query: UsageQueryDto,
  ) {
    return this.qa.usage(auth, query);
  }
}
