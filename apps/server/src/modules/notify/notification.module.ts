import { Global, Module } from '@nestjs/common';
import { ChannelModule } from '../channel/channel.module';
import { CHANNEL_ADAPTERS } from '../channel/channel.types';
import { NotificationController } from './notification.controller';
import { NotificationRepository } from './notification.repository';
import { NotificationService } from './notification.service';
import { NOTIFICATION_CHANNEL_ADAPTERS } from './notification.types';

@Global()
@Module({
  imports: [ChannelModule],
  controllers: [NotificationController],
  providers: [
    NotificationRepository,
    NotificationService,
    {
      provide: NOTIFICATION_CHANNEL_ADAPTERS,
      useFactory: (adapters: unknown[]) => adapters,
      inject: [CHANNEL_ADAPTERS],
    },
  ],
  exports: [NotificationRepository, NotificationService],
})
export class NotificationModule {}
