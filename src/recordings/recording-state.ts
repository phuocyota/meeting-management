import { EgressStatus } from 'livekit-server-sdk';

export const RECORDING_STATUSES = [
  'starting',
  'active',
  'stopping',
  'completed',
  'failed',
  'deleted',
] as const;
export type RecordingStatus = (typeof RECORDING_STATUSES)[number];

/** Trạng thái còn giữ egress (chiếm slot đồng thời, có chỉ báo đang ghi). */
export const LIVE_STATUSES: RecordingStatus[] = [
  'starting',
  'active',
  'stopping',
];
export const isLive = (status: RecordingStatus) =>
  LIVE_STATUSES.includes(status);

const RANK: Record<RecordingStatus, number> = {
  starting: 0,
  active: 1,
  stopping: 2,
  completed: 3,
  failed: 3,
  deleted: 4,
};

export interface Transition {
  status: RecordingStatus;
  errorCode: string | null;
}

/**
 * Trạng thái mới từ trạng thái egress; null khi không đổi (sự kiện lùi bậc, trùng, hoặc bản ghi đã kết thúc).
 * fileReady chỉ có nghĩa với COMPLETE/LIMIT_REACHED: file đã nằm trong storage và có dung lượng.
 */
export function nextStatus(
  current: RecordingStatus,
  egress: EgressStatus,
  fileReady: boolean,
): Transition | null {
  if (RANK[current] >= 3) return null;
  const target = egressTarget(egress, fileReady);
  if (!target || target.status === current) return null;
  if (RANK[target.status] < RANK[current]) return null;
  return target;
}

function egressTarget(
  egress: EgressStatus,
  fileReady: boolean,
): Transition | null {
  switch (egress) {
    case EgressStatus.EGRESS_STARTING:
      return { status: 'starting', errorCode: null };
    case EgressStatus.EGRESS_ACTIVE:
      return { status: 'active', errorCode: null };
    case EgressStatus.EGRESS_ENDING:
      return { status: 'stopping', errorCode: null };
    case EgressStatus.EGRESS_COMPLETE:
      return fileReady
        ? { status: 'completed', errorCode: null }
        : { status: 'failed', errorCode: 'RECORDING_FILE_MISSING' };
    case EgressStatus.EGRESS_LIMIT_REACHED:
      return {
        status: fileReady ? 'completed' : 'failed',
        errorCode: 'LIMIT_REACHED',
      };
    case EgressStatus.EGRESS_FAILED:
      return { status: 'failed', errorCode: 'EGRESS_FAILED' };
    case EgressStatus.EGRESS_ABORTED:
      return { status: 'failed', errorCode: 'EGRESS_ABORTED' };
    default:
      return null;
  }
}

/** Egress đã kết thúc (không còn chạy). */
export function egressEnded(status: EgressStatus) {
  return status >= EgressStatus.EGRESS_COMPLETE;
}

/** Sự kiện cũ hơn trạng thái đã lưu (LiveKit có thể gửi webhook không theo thứ tự). */
export function isStale(stored: string | null, updatedAt: bigint): boolean {
  if (stored === null || !updatedAt) return false;
  return updatedAt < BigInt(stored);
}

/** Thời điểm nano giây của LiveKit sang Date; 0 → null. */
export function nanosToDate(value: bigint | undefined): Date | null {
  if (!value) return null;
  return new Date(Number(value / 1_000_000n));
}
