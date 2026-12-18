import { Global, Module } from '@nestjs/common';
import { ChannelModule } from '../channel/channel.module';
import { CHANNEL_ADAPTERS } from '../channel/channel.types';
import { NotificationController } from './notification.controller';
import { NotificationRepository } from './notification.repository';
import { NotificationService } from './notification.service';
import { NOTIFICATION_CHANNEL_ADAPTERS } from './notification.types';
import { RealtimeService } from './realtime.service';
import { RobotService } from './robot.service';

@Global()
@Module({
  imports: [ChannelModule],
  controllers: [NotificationController],
  providers: [
    NotificationRepository,
    RealtimeService,
    RobotService,
    NotificationService,
    {
      provide: NOTIFICATION_CHANNEL_ADAPTERS,
      useFactory: (adapters: unknown[]) => adapters,
      inject: [CHANNEL_ADAPTERS],
    },
  ],
  exports: [NotificationRepository, NotificationService, RealtimeService, RobotService],
})
export class NotificationModule {}