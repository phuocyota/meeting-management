import { isAbsolute, resolve } from 'node:path';
import { EncodingOptionsPreset } from 'livekit-server-sdk';
import { USER_ROLES, type UserRole } from '../database/entities/user.entity';

export const RECORDING_LAYOUTS = ['speaker', 'grid'] as const;
export type RecordingLayout = (typeof RECORDING_LAYOUTS)[number];

const PRESETS = {
  H264_720P_30: EncodingOptionsPreset.H264_720P_30,
  H264_720P_60: EncodingOptionsPreset.H264_720P_60,
  H264_1080P_30: EncodingOptionsPreset.H264_1080P_30,
} as const;
type PresetName = keyof typeof PRESETS;

export interface RecordingConfig {
  enabled: boolean;
  storage: 'local' | 'nas';
  /** Thư mục gốc trong container Egress (ví dụ /out). */
  egressRoot: string;
  /** Thư mục trên máy chạy BE tương ứng egressRoot (mặc định <repo>/uploads, mount vào Egress tại egressRoot). */
  localRoot: string;
  layout: RecordingLayout;
  preset: EncodingOptionsPreset;
  maxConcurrent: number;
  maxDurationMs: number;
  minFreeBytes: number;
  stopFreeBytes: number;
  /** 0: không giới hạn. */
  userQuotaBytes: number;
  allowedRoles: UserRole[];
  reconcileSeconds: number;
  startTimeoutMs: number;
  playbackTtlSeconds: number;
  /** Lịch tự ghi hình: chờ người vào phòng tối đa bao lâu sau giờ hẹn. */
  scheduleGraceMs: number;
}

const GB = 1024 ** 3;

/** Thư mục gốc của repo (src/recordings hoặc dist/recordings -> ../..). */
const projectRoot = resolve(__dirname, '..', '..');

/**
 * Thư mục lưu video trên máy chạy BE: mặc định uploads/ cùng cấp source (VPS: /meeting-management/uploads).
 * Đường dẫn tương đối tính từ thư mục repo.
 */
export function recordingLocalRoot(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return resolve(projectRoot, env.RECORDING_LOCAL_ROOT?.trim() || 'uploads');
}

const text = (env: NodeJS.ProcessEnv, name: string) => env[name]?.trim() ?? '';

function num(env: NodeJS.ProcessEnv, name: string, fallback: number) {
  const raw = text(env, name);
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** Ghi hình bật mặc định; chỉ tắt khi RECORDING_ENABLED là false/0/no/off. */
export function recordingEnabled(env: NodeJS.ProcessEnv = process.env) {
  return !['false', '0', 'no', 'off'].includes(
    text(env, 'RECORDING_ENABLED').toLowerCase(),
  );
}

/** Lỗi cấu hình ghi hình; chỉ kiểm khi RECORDING_ENABLED bật. */
export function recordingEnvErrors(env: Record<string, unknown>): string[] {
  const e = env as NodeJS.ProcessEnv;
  if (!recordingEnabled(e)) return [];
  const errors: string[] = [];
  const storage = text(e, 'RECORDING_STORAGE') || 'local';
  if (storage === 's3') errors.push('RECORDING_STORAGE=s3 chưa được hỗ trợ');
  else if (!['local', 'nas'].includes(storage)) {
    errors.push('RECORDING_STORAGE phải là local hoặc nas');
  }
  const egressRoot = text(e, 'RECORDING_EGRESS_ROOT');
  if (egressRoot && !isAbsolute(egressRoot)) {
    errors.push(
      'RECORDING_EGRESS_ROOT phải là đường dẫn tuyệt đối trong container Egress',
    );
  }
  const layout = text(e, 'RECORDING_LAYOUT');
  if (layout && !RECORDING_LAYOUTS.includes(layout as RecordingLayout)) {
    errors.push('RECORDING_LAYOUT phải là ' + RECORDING_LAYOUTS.join(' hoặc '));
  }
  const preset = text(e, 'RECORDING_PRESET');
  if (preset && !(preset in PRESETS)) {
    errors.push(
      'RECORDING_PRESET phải là một trong ' + Object.keys(PRESETS).join(', '),
    );
  }
  const roles = text(e, 'RECORDING_ALLOWED_ROLES');
  if (
    roles &&
    roles.split(',').some((r) => !USER_ROLES.includes(r.trim() as UserRole))
  ) {
    errors.push('RECORDING_ALLOWED_ROLES chỉ gồm ' + USER_ROLES.join(', '));
  }
  return errors;
}

export function recordingConfig(
  env: NodeJS.ProcessEnv = process.env,
): RecordingConfig {
  const roles = (text(env, 'RECORDING_ALLOWED_ROLES') || 'pro,admin')
    .split(',')
    .map((role) => role.trim())
    .filter((role): role is UserRole => USER_ROLES.includes(role as UserRole));
  const preset = text(env, 'RECORDING_PRESET') as PresetName;
  const layout = text(env, 'RECORDING_LAYOUT') as RecordingLayout;
  return {
    enabled: recordingEnabled(env),
    storage: text(env, 'RECORDING_STORAGE') === 'nas' ? 'nas' : 'local',
    egressRoot: text(env, 'RECORDING_EGRESS_ROOT') || '/out',
    localRoot: recordingLocalRoot(env),
    layout: RECORDING_LAYOUTS.includes(layout) ? layout : 'speaker',
    preset: PRESETS[preset] ?? EncodingOptionsPreset.H264_720P_30,
    maxConcurrent: Math.max(
      1,
      Math.floor(num(env, 'RECORDING_MAX_CONCURRENT', 1)),
    ),
    maxDurationMs: num(env, 'RECORDING_MAX_DURATION_MINUTES', 120) * 60_000,
    minFreeBytes: num(env, 'RECORDING_MIN_FREE_GB', 10) * GB,
    stopFreeBytes: num(env, 'RECORDING_STOP_FREE_GB', 3) * GB,
    userQuotaBytes: num(env, 'RECORDING_USER_QUOTA_GB', 20) * GB,
    allowedRoles: roles,
    reconcileSeconds: num(env, 'RECORDING_RECONCILE_SECONDS', 30),
    startTimeoutMs: num(env, 'RECORDING_START_TIMEOUT_SECONDS', 120) * 1000,
    playbackTtlSeconds: Math.max(
      30,
      num(env, 'RECORDING_PLAYBACK_TTL_SECONDS', 300),
    ),
    scheduleGraceMs: num(env, 'RECORDING_SCHEDULE_GRACE_MINUTES', 60) * 60_000,
  };
}
