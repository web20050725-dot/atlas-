import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { NotificationService } from './notification.service';
import { RealtimeService } from './realtime.service';
import { RobotService } from './robot.service';
import {
  notificationListQuerySchema,
  notificationPreferenceSchema,
  robotDeliveryQuerySchema,
  type NotificationListQueryInput,
  type NotificationPreferenceInput,
  type RobotDeliveryQueryInput,
} from './notification.schemas';

const notificationIdSchema = z.string().uuid();

@Controller('notifications')
export class NotificationController {
  constructor(
    @Inject(NotificationService) private readonly notificationService: NotificationService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(RobotService) private readonly robotService: RobotService,
  ) {}

  /** 登录态 SSE 实时事件流：推送 notification.created / unread.updated / config.version。 */
  @Get('stream')
  async stream(
    @CurrentAuth() auth: AuthContext,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const summary = await this.notificationService.unreadCount(auth);
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    let closed = false;
    let heartbeat: NodeJS.Timeout | undefined;
    let unsubscribe = (): void => undefined;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      unsubscribe();
      try {
        if (!raw.writableEnded) raw.end();
      } catch {
        // 客户端已断开时忽略
      }
    };
    const send = (event: string, data: unknown) => {
      if (closed || raw.writableEnded) return;
      raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    unsubscribe = this.realtime.subscribe(auth.tenant.id, auth.user.id, send, cleanup);
    send('connected', {
      unread: summary.unread,
      todo: summary.todo,
      configVersion: auth.currentUser.configVersion,
    });
    heartbeat = setInterval(() => {
      if (closed || raw.writableEnded) return;
      raw.write(': ping\n\n');
    }, 15_000);
    heartbeat.unref?.();
    request.raw.on('close', cleanup);
    raw.on('close', cleanup);
  }

  @Get('robots')
  async robots(@CurrentAuth() auth: AuthContext) {
    return this.robotService.listRobots(auth);
  }

  @Get('robots/deliveries')
  async robotDeliveries(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(robotDeliveryQuerySchema)) query: RobotDeliveryQueryInput,
  ) {
    return this.robotService.listDeliveries(auth, query);
  }

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(notificationListQuerySchema)) query: NotificationListQueryInput,
  ) {
    return this.notificationService.list(auth, query);
  }

  @Get('unread-count')
  async unreadCount(@CurrentAuth() auth: AuthContext) {
    return this.notificationService.unreadCount(auth);
  }

  @Get('preferences')
  async getPreferences(@CurrentAuth() auth: AuthContext) {
    return this.notificationService.getPreferences(auth);
  }

  @Put('preferences')
  @HttpCode(200)
  async updatePreferences(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(notificationPreferenceSchema)) body: NotificationPreferenceInput,
  ) {
    return this.notificationService.updatePreferences(auth, body);
  }

  @Post('read-all')
  @HttpCode(200)
  async readAll(@CurrentAuth() auth: AuthContext) {
    return this.notificationService.readAll(auth);
  }

  @Post(':id/read')
  @HttpCode(200)
  async markRead(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ZodValidationPipe(notificationIdSchema)) id: string,
  ) {
    const result = await this.notificationService.markRead(auth, id);
    return { id: result.id, isRead: result.isRead, readAt: result.readAt };
  }
}