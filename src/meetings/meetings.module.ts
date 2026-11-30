import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { LiveKitService } from '../livekit/livekit.service';
import { MeetingExpiryService } from './meeting-expiry.service';
import { MeetingWebhookController } from './meeting-webhook.controller';
import { MeetingWebhookService } from './meeting-webhook.service';
import { MeetingsController } from './meetings.controller';
import { MeetingsService } from './meetings.service';

@Module({
  imports: [UsersModule],
  controllers: [MeetingsController, MeetingWebhookController],
  providers: [
    MeetingsService,
    MeetingWebhookService,
    MeetingExpiryService,
    LiveKitService,
  ],
})
export class MeetingsModule {}
