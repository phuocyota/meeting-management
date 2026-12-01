import { Module } from '@nestjs/common';
import { LiveKitModule } from '../livekit/livekit.module';
import { recordingConfig } from './recording-config';
import { RecordingNotifier } from './recording-notifier';
import { RecordingPlaybackController } from './recording-playback.controller';
import { RecordingReconcileService } from './recording-reconcile.service';
import { RecordingSchedulesService } from './recording-schedules.service';
import { RecordingWebhookService } from './recording-webhook.service';
import { RecordingsController } from './recordings.controller';
import { RecordingsService } from './recordings.service';
import { LocalRecordingStorage } from './storage/local-recording-storage';
import { RECORDING_STORAGE } from './storage/recording-storage';

/**
 * Ghi hình cuộc họp (LiveKit Room Composite Egress). Bật mặc định, tắt bằng RECORDING_ENABLED=false; khi tắt chỉ chặn bắt đầu ghi mới,
 * còn dừng/xem lại/webhook/reconciliation vẫn chạy để chốt các bản ghi dở.
 * Không import MeetingsModule (tránh vòng phụ thuộc): đọc bảng meetings/meeting_members trực tiếp.
 */
@Module({
  imports: [LiveKitModule],
  controllers: [RecordingsController, RecordingPlaybackController],
  providers: [
    RecordingsService,
    RecordingSchedulesService,
    RecordingWebhookService,
    RecordingReconcileService,
    RecordingNotifier,
    {
      provide: RECORDING_STORAGE,
      useFactory: () => {
        const config = recordingConfig();
        return new LocalRecordingStorage(
          config.storage,
          config.egressRoot,
          config.localRoot,
        );
      },
    },
  ],
  exports: [RecordingWebhookService, RecordingsService],
})
export class RecordingsModule {}
