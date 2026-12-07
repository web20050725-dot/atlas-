import { Module } from '@nestjs/common';
import { NotificationController } from './notification.controller';
import { NotificationRepository } from './notification.repository';
import { NotificationService } from './notification.service';
import {
  NOTIFICATION_CHANNEL_ADAPTERS,
  type NotificationChannelAdapter,
} from './notification.types';

@Module({
  controllers: [NotificationController],
  providers: [
    NotificationRepository,
    NotificationService,
    {
      provide: NOTIFICATION_CHANNEL_ADAPTERS,
      useValue: [] as NotificationChannelAdapter[],
    },
  ],
  exports: [NotificationRepository, NotificationService],
})
export class NotificationModule {}
