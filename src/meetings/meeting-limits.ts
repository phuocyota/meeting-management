import { numberEnv } from '../config/env';
import type { UserRole } from '../database/entities/user.entity';
import type { MeetingEntity } from '../database/entities/meeting.entity';

/**
 * Thời lượng tối đa (ms) của cuộc họp do tài khoản hạng này tạo; null: không giới hạn.
 * Tạm thời không giới hạn: chỉ bật lại khi đặt MEETING_BASIC_MAX_MINUTES > 0.
 */
export function meetingDurationLimitMs(role: UserRole): number | null {
  if (role !== 'basic') return null;
  const minutes = numberEnv('MEETING_BASIC_MAX_MINUTES', 0);
  return minutes > 0 ? minutes * 60_000 : null;
}

/** Cuộc họp đã quá hạn (dù bộ quét chưa kịp chuyển sang ended). */
export function meetingExpired(
  meeting: Pick<MeetingEntity, 'expiresAt'>,
  now = Date.now(),
): boolean {
  return meeting.expiresAt !== null && +meeting.expiresAt <= now;
}

/** Còn diễn ra: active và chưa quá hạn. Dùng ở mọi chỗ quyết định cho vào phòng. */
export function meetingOpen(
  meeting: Pick<MeetingEntity, 'status' | 'expiresAt'>,
  now = Date.now(),
): boolean {
  return meeting.status === 'active' && !meetingExpired(meeting, now);
}
