import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { NotificationService } from './notification.service';
import {
  notificationListQuerySchema,
  notificationPreferenceSchema,
  type NotificationListQueryInput,
  type NotificationPreferenceInput,
} from './notification.schemas';

const notificationIdSchema = z.string().uuid();

@Controller('notifications')
export class NotificationController {
  constructor(
    @Inject(NotificationService) private readonly notificationService: NotificationService,
  ) {}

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
