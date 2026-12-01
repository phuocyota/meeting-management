import { Injectable, Logger } from '@nestjs/common';
import type { MeetingRecordingScheduleEntity } from '../database/entities/meeting-recording-schedule.entity';
import type { MeetingRecordingEntity } from '../database/entities/meeting-recording.entity';
import { LiveKitService } from '../livekit/livekit.service';
import { MEETING_TOPICS, meetingRoomName } from '../meetings/meeting-room';
import { toScheduleView, toSummary } from './recording-view';

/** Thông báo realtime cho toàn phòng (topic meeting.recording). Phụ: DB đã commit, client hỏi lại được qua API. */
@Injectable()
export class RecordingNotifier {
  private readonly logger = new Logger(RecordingNotifier.name);

  constructor(private readonly livekit: LiveKitService) {}

  changed(recording: MeetingRecordingEntity) {
    return this.send(recording.roomName, {
      type: 'recording_changed',
      meetingId: recording.meetingId,
      recording: toSummary(recording),
    });
  }

  /** schedule null: không còn lịch tự ghi đang chờ (đã huỷ/đã chạy). */
  scheduleChanged(
    meetingId: string,
    schedule: MeetingRecordingScheduleEntity | null,
  ) {
    return this.send(meetingRoomName(meetingId), {
      type: 'recording_schedule_changed',
      meetingId,
      schedule:
        schedule && schedule.status === 'scheduled'
          ? toScheduleView(schedule)
          : null,
    });
  }

  private async send(roomName: string, payload: Record<string, unknown>) {
    try {
      await this.livekit.sendData(roomName, MEETING_TOPICS.recording, payload);
    } catch (error) {
      this.logger.warn('Không gửi được thông báo ghi hình: ' + String(error));
    }
  }
}
