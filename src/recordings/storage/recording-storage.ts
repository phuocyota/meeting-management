import type { Readable } from 'node:stream';
import type { EncodedFileOutput } from 'livekit-server-sdk';
import type { RecordingStorageKind } from '../../database/entities/meeting-recording.entity';

export const RECORDING_STORAGE = Symbol('RECORDING_STORAGE');

/**
 * Nơi lưu file ghi hình. Local/NAS: Egress ghi vào thư mục mount chung với máy chạy BE.
 * S3 (sau này): Egress upload thẳng, BE phát qua presigned URL.
 */
export interface RecordingStorage {
  readonly kind: RecordingStorageKind;
  /** Output truyền vào StartEgress cho key này. */
  egressOutput(key: string): EncodedFileOutput;
  stat(key: string): Promise<{ size: number; mtime: Date } | null>;
  /** Đọc file (có thể theo byte range, end tính cả byte cuối). */
  openRead(
    key: string,
    range?: { start: number; end: number },
  ): Promise<Readable>;
  /** Idempotent: không có file vẫn coi như thành công. */
  delete(key: string): Promise<void>;
  /** Dung lượng còn trống (byte); null nếu không đo được. */
  freeBytes(): Promise<number | null>;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const KEY_PATTERN = new RegExp('^meetings/' + UUID + '/' + UUID + '\\.mp4$');

/** Key do server sinh: meetings/<meetingId>/<recordingId>.mp4 (không nhận đường dẫn từ client). */
export function recordingKey(meetingId: string, recordingId: string): string {
  const key =
    'meetings/' +
    meetingId.toLowerCase() +
    '/' +
    recordingId.toLowerCase() +
    '.mp4';
  assertValidKey(key);
  return key;
}

export function assertValidKey(key: string) {
  if (!KEY_PATTERN.test(key))
    throw new Error('storage key không hợp lệ: ' + key);
}

/** recordingId nằm trong đường dẫn file của egress (khớp egress khi chưa lưu được egress_id). */
export function recordingIdFromPath(path: string | undefined): string | null {
  const match = new RegExp(
    'meetings/' + UUID + '/(' + UUID + ')\\.mp4$',
    'i',
  ).exec(path ?? '');
  return match?.[1]?.toLowerCase() ?? null;
}
