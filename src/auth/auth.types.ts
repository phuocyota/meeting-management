import type { UserRole } from '../database/entities/user.entity';

/**
 * Người gọi API đã xác thực.
 * - `user`: tài khoản trong bảng `users`.
 * - `guest`: khách vào bằng tên; token chỉ dùng được cho đúng một cuộc họp (`meetingId`).
 */
export interface MeetingUser {
  userId: string;
  name: string;
  kind: 'user' | 'guest';
  /** Cuộc họp mà token khách được cấp; null với tài khoản. */
  meetingId: string | null;
  /** Hạng tài khoản đọc từ DB mỗi request; khách không có. */
  role?: UserRole;
}

export const isGuest = (user: MeetingUser) => user.kind === 'guest';

export const isSystemAdmin = (user: MeetingUser) =>
  user.kind === 'user' && user.role === 'admin';
