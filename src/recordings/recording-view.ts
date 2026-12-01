import type { MeetingRecordingScheduleEntity } from '../database/entities/meeting-recording-schedule.entity';
import type { MeetingRecordingEntity } from '../database/entities/meeting-recording.entity';
import type { RecordingStatus } from './recording-state';

/** Gửi cho mọi thành viên (chỉ báo đang ghi). Không có thông tin file. */
export interface RecordingSummary {
  id: string;
  meetingId: string;
  status: RecordingStatus;
  startedBy: { userId: string; name: string | null };
  requestedAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
  /** Giờ tự dừng (lịch tự ghi có thời lượng); null: không đặt. */
  stopAt: Date | null;
}

/** Cho người xem lại được (chủ sở hữu, chủ trì hiện tại, system admin). */
export interface RecordingView extends RecordingSummary {
  meetingTitle: string | null;
  ownerId: string;
  layout: string;
  durationMs: number | null;
  sizeBytes: number | null;
  mimeType: 'video/mp4';
  stoppedBy: string | null;
  stoppedReason: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  canPlay: boolean;
  canDelete: boolean;
}

export interface RecordingScheduleView {
  id: string;
  meetingId: string;
  startAt: Date;
  durationMinutes: number | null;
  layout: string;
  status: MeetingRecordingScheduleEntity['status'];
  createdBy: { userId: string; name: string | null };
  recordingId: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
}

const toNumber = (value: string | null) =>
  value === null ? null : Number(value);

export function toSummary(recording: MeetingRecordingEntity): RecordingSummary {
  return {
    id: recording.id,
    meetingId: recording.meetingId,
    status: recording.status,
    startedBy: { userId: recording.startedBy, name: recording.startedByName },
    requestedAt: recording.requestedAt,
    startedAt: recording.startedAt,
    endedAt: recording.endedAt,
    stopAt: recording.stopAt,
  };
}

export function toRecordingView(
  recording: MeetingRecordingEntity,
  meetingTitle: string | null,
  canDelete: boolean,
): RecordingView {
  const live = ['starting', 'active', 'stopping'].includes(recording.status);
  return {
    ...toSummary(recording),
    meetingTitle,
    ownerId: recording.ownerId,
    layout: recording.layout,
    durationMs: toNumber(recording.durationMs),
    sizeBytes: toNumber(recording.sizeBytes),
    mimeType: 'video/mp4',
    stoppedBy: recording.stoppedBy,
    stoppedReason: recording.stoppedReason,
    errorCode: recording.errorCode,
    // Thông báo lỗi của egress có thể chứa đường dẫn nội bộ: chỉ trả mã lỗi.
    errorMessage:
      recording.status === 'failed' ? 'Ghi hình không thành công' : null,
    canPlay: recording.status === 'completed',
    canDelete: canDelete && !live && recording.status !== 'deleted',
  };
}

export function toScheduleView(
  schedule: MeetingRecordingScheduleEntity,
): RecordingScheduleView {
  return {
    id: schedule.id,
    meetingId: schedule.meetingId,
    startAt: schedule.startAt,
    durationMinutes: schedule.durationMinutes,
    layout: schedule.layout,
    status: schedule.status,
    createdBy: { userId: schedule.createdBy, name: schedule.createdByName },
    recordingId: schedule.recordingId,
    attempts: schedule.attempts,
    lastError: schedule.lastError,
    createdAt: schedule.createdAt,
  };
}
