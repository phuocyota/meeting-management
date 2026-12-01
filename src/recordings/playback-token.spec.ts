import * as jwt from 'jsonwebtoken';
import { signToken, verifyToken } from '../auth/tokens';
import { signPlaybackToken, verifyPlaybackToken } from './playback-token';
import { parseRange } from './recording-playback.controller';
import {
  recordingConfig,
  recordingEnabled,
  recordingEnvErrors,
} from './recording-config';

const RID = '22222222-2222-4222-8222-222222222222';

describe('playback token', () => {
  beforeEach(() => {
    process.env.MEETING_JWT_SECRET = 'playback-test-secret-that-is-long-enough';
  });

  it('ký và xác minh, gắn với bản ghi và mục đích', () => {
    const { token } = signPlaybackToken(
      { sub: 'u1', rid: RID, purpose: 'playback' },
      60,
    );
    expect(verifyPlaybackToken(token)).toEqual({
      sub: 'u1',
      rid: RID,
      purpose: 'playback',
    });
  });

  it('hết hạn, sai chữ ký, token đăng nhập đều bị từ chối; playback token không dùng làm token đăng nhập', () => {
    const expired = jwt.sign(
      { rid: RID, purpose: 'playback' },
      process.env.MEETING_JWT_SECRET!,
      {
        issuer: 'meeting-management',
        audience: 'recording-playback',
        subject: 'u1',
        expiresIn: -10,
      },
    );
    expect(verifyPlaybackToken(expired)).toBeNull();
    expect(verifyPlaybackToken(undefined)).toBeNull();
    const { token } = signPlaybackToken(
      { sub: 'u1', rid: RID, purpose: 'download' },
      60,
    );
    expect(verifyPlaybackToken(token + 'x')).toBeNull();
    const login = signToken({ sub: 'u1', typ: 'user', name: 'A' }).accessToken;
    expect(verifyPlaybackToken(login)).toBeNull();
    expect(verifyToken(token)).toBeNull();
  });
});

describe('parseRange', () => {
  it.each([
    [undefined, null],
    ['bytes=0-99', { start: 0, end: 99 }],
    ['bytes=900-', { start: 900, end: 999 }],
    ['bytes=-100', { start: 900, end: 999 }],
    ['bytes=0-5000', { start: 0, end: 999 }],
    ['bytes=1000-', 'invalid'],
    ['bytes=5-1', 'invalid'],
    ['bytes=0-1,4-5', 'invalid'],
    ['items=0-1', 'invalid'],
  ])('%s', (header, expected) => {
    expect(parseRange(header, 1000)).toEqual(expected);
  });
});

describe('recording config', () => {
  it('tắt thì không kiểm cấu hình; bật thì kiểm', () => {
    expect(
      recordingEnvErrors({
        RECORDING_ENABLED: 'false',
        RECORDING_STORAGE: 's3',
      }),
    ).toEqual([]);
    expect(recordingEnvErrors({ RECORDING_STORAGE: 's3' })).toHaveLength(1);
    expect(
      recordingEnvErrors({
        RECORDING_ENABLED: 'true',
        RECORDING_STORAGE: 's3',
        RECORDING_EGRESS_ROOT: 'relative/path',
        RECORDING_LAYOUT: 'x',
        RECORDING_PRESET: 'y',
        RECORDING_ALLOWED_ROLES: 'pro,vip',
      }),
    ).toHaveLength(5);
    expect(recordingEnvErrors({ RECORDING_ENABLED: 'true' })).toEqual([]);
  });

  it.each([
    [undefined, true],
    ['', true],
    ['true', true],
    ['false', false],
    ['0', false],
    ['no', false],
    ['OFF', false],
  ])('RECORDING_ENABLED=%s -> enabled %s', (value, expected) => {
    expect(recordingEnabled({ RECORDING_ENABLED: value })).toBe(expected);
  });

  it('mặc định an toàn', () => {
    const config = recordingConfig({});
    expect(config).toMatchObject({
      enabled: true,
      storage: 'local',
      egressRoot: '/out',
      layout: 'speaker',
      maxConcurrent: 1,
      allowedRoles: ['pro', 'admin'],
    });
    // Mặc định uploads/ cùng cấp source (VPS: /meeting-management/uploads).
    expect(config.localRoot).toMatch(/[\\/]uploads$/);
  });
});
