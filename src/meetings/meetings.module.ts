import { Module } from '@nestjs/common';
import { LiveKitModule } from '../livekit/livekit.module';
import { RecordingsModule } from '../recordings/recordings.module';
import { UsersModule } from '../users/users.module';
import { MeetingExpiryService } from './meeting-expiry.service';
import { MeetingWebhookController } from './meeting-webhook.controller';
import { MeetingWebhookService } from './meeting-webhook.service';
import { MeetingsController } from './meetings.controller';
import { MeetingsService } from './meetings.service';

@Module({
  imports: [UsersModule, LiveKitModule, RecordingsModule],
  controllers: [MeetingsController, MeetingWebhookController],
  providers: [MeetingsService, MeetingWebhookService, MeetingExpiryService],
})
export class MeetingsModule {}
