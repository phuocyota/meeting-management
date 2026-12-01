import * as jwt from 'jsonwebtoken';

/** Token phát/tải video: ngắn hạn, gắn với một bản ghi và mục đích, audience riêng (không dùng thay token đăng nhập). */
const ISSUER = 'meeting-management';
const AUDIENCE = 'recording-playback';

export type PlaybackPurpose = 'playback' | 'download';

export interface PlaybackClaims {
  sub: string;
  rid: string;
  purpose: PlaybackPurpose;
}

function secret(): string | null {
  const value = process.env.MEETING_JWT_SECRET?.trim();
  return value && value.length >= 32 ? value : null;
}

export function signPlaybackToken(claims: PlaybackClaims, ttlSeconds: number) {
  const key = secret();
  if (!key) throw new Error('MEETING_JWT_SECRET chưa được cấu hình');
  const token = jwt.sign({ rid: claims.rid, purpose: claims.purpose }, key, {
    algorithm: 'HS256',
    issuer: ISSUER,
    audience: AUDIENCE,
    subject: claims.sub,
    expiresIn: ttlSeconds,
  });
  return {
    token,
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
  };
}

export function verifyPlaybackToken(
  token: string | undefined,
): PlaybackClaims | null {
  const key = secret();
  if (!key || !token) return null;
  try {
    const payload = jwt.verify(token, key, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    if (typeof payload !== 'object') return null;
    const { sub, rid, purpose } = payload as Partial<PlaybackClaims>;
    if (typeof sub !== 'string' || typeof rid !== 'string') return null;
    if (purpose !== 'playback' && purpose !== 'download') return null;
    return { sub, rid, purpose };
  } catch {
    return null;
  }
}
