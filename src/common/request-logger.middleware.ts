import { Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Header mang mã request: nhận từ proxy (nếu hợp lệ) hoặc tự sinh, luôn trả lại cho client. */
export const REQUEST_ID_HEADER = 'x-request-id';
const VALID_ID = /^[\w.-]{1,64}$/;
/** Tham số query chứa bí mật (token phát video, api key…) không được ghi ra log. */
const SECRET_PARAM = /token|ticket|key|secret|password|signature|code/i;
/** Header chứa thông tin đăng nhập. */
const SECRET_HEADER =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key)$|token|secret/i;
/** Trường body chứa bí mật (mật khẩu, token…). */
const SECRET_FIELD =
  /pass(word)?|token|ticket|secret|api.?key|signature|authorization|cookie/i;
const MASK = '***';
const DEFAULT_MAX_DETAIL = 4096;

type LoggedRequest = Request & {
  id?: string;
  user?: { userId?: string; kind?: string };
};

/** Bật mặc định; tắt bằng REQUEST_LOG=false. Khi chạy test (NODE_ENV=test) tắt trừ khi REQUEST_LOG=true. */
export function requestLogEnabled(env: NodeJS.ProcessEnv = process.env) {
  if (env.REQUEST_LOG) return env.REQUEST_LOG.toLowerCase() !== 'false';
  return env.NODE_ENV !== 'test';
}

/** basic: chỉ dòng tóm tắt; full (mặc định): kèm header và body đã che bí mật. */
export function requestLogDetail(env: NodeJS.ProcessEnv = process.env) {
  return env.REQUEST_LOG_DETAIL?.toLowerCase() === 'basic' ? 'basic' : 'full';
}

/** Giới hạn độ dài phần chi tiết (ký tự), tránh log phình khi body lớn. */
export function requestLogMaxDetail(env: NodeJS.ProcessEnv = process.env) {
  const value = Number(env.REQUEST_LOG_MAX_BODY);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_DETAIL;
}

/** Header đã che bí mật; Authorization giữ lại kiểu (Bearer/Basic) để biết request có đăng nhập. */
export function redactHeaders(
  headers: Record<string, string | string[] | undefined>,
) {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (!SECRET_HEADER.test(name)) out[name] = value;
    else if (
      name.toLowerCase() === 'authorization' &&
      typeof value === 'string'
    )
      out[name] = (value.split(' ')[0] || '') + ' ' + MASK;
    else out[name] = MASK;
  }
  return out;
}

/** Bản sao body với các trường bí mật bị che (đệ quy, giới hạn độ sâu). */
export function redactBody(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 6) return '[...]';
  if (Buffer.isBuffer(value)) return '[binary ' + value.length + 'B]';
  if (Array.isArray(value))
    return value.map((item) => redactBody(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_FIELD.test(key) ? MASK : redactBody(item, depth + 1);
  }
  return out;
}

/** Phần chi tiết của request: header và body (nếu có), dạng JSON một dòng, cắt theo giới hạn. */
export function requestDetail(
  req: Pick<Request, 'headers' | 'body'>,
  max = DEFAULT_MAX_DETAIL,
): string {
  const body: unknown = req.body;
  const hasBody =
    body !== undefined &&
    body !== null &&
    !(
      typeof body === 'object' &&
      !Buffer.isBuffer(body) &&
      !Object.keys(body).length
    );
  const text = JSON.stringify({
    headers: redactHeaders(req.headers),
    ...(hasBody ? { body: redactBody(body) } : {}),
  });
  return text.length > max
    ? text.slice(0, max) + '…(+' + (text.length - max) + ' ký tự)'
    : text;
}

/** Đường dẫn để ghi log: che giá trị các tham số bí mật trong query. */
export function redactUrl(url: string): string {
  const index = url.indexOf('?');
  if (index < 0) return url;
  const params = new URLSearchParams(url.slice(index + 1));
  for (const key of [...new Set(params.keys())]) {
    if (SECRET_PARAM.test(key)) params.set(key, '***');
  }
  return url.slice(0, index) + '?' + params.toString().replace(/%2A/g, '*');
}

/**
 * Ghi một dòng log cho mỗi request khi phản hồi xong (hoặc client ngắt giữa chừng):
 * method, đường dẫn (đã che token), status, thời gian xử lý, dung lượng, IP, người dùng, mã request.
 * Chế độ full (mặc định) kèm header và body; mật khẩu, token, cookie, Authorization bị che.
 * Không ghi body của response. 5xx → error, 4xx → warn, còn lại → log.
 */
@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');
  private readonly enabled = requestLogEnabled();
  private readonly full = requestLogDetail() === 'full';
  private readonly maxDetail = requestLogMaxDetail();

  use(req: LoggedRequest, res: Response, next: NextFunction) {
    const incoming = req.headers[REQUEST_ID_HEADER];
    const id =
      typeof incoming === 'string' && VALID_ID.test(incoming)
        ? incoming
        : randomUUID();
    req.id = id;
    res.setHeader(REQUEST_ID_HEADER, id);
    if (!this.enabled) return next();

    const started = process.hrtime.bigint();
    let done = false;
    const finish = (aborted: boolean) => {
      if (done) return;
      done = true;
      // Health check chạy liên tục: chỉ ghi khi lỗi.
      if (req.path === '/health' && res.statusCode < 400 && !aborted) return;
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const length = res.getHeader('content-length');
      const forwarded = req.headers['x-forwarded-for'];
      const ip =
        (typeof forwarded === 'string' && forwarded.split(',')[0].trim()) ||
        req.ip ||
        '-';
      const user = req.user?.userId
        ? req.user.userId + (req.user.kind === 'guest' ? '(guest)' : '')
        : '-';
      const line = [
        req.method,
        redactUrl(req.originalUrl || req.url),
        aborted ? 'ABORTED' : String(res.statusCode),
        ms.toFixed(1) + 'ms',
        length !== undefined ? String(length) + 'B' : '-',
        'ip=' + ip,
        'user=' + user,
        'rid=' + id,
        ...(this.full ? [requestDetail(req, this.maxDetail)] : []),
      ].join(' ');
      if (aborted || res.statusCode >= 500) this.logger.error(line);
      else if (res.statusCode >= 400) this.logger.warn(line);
      else this.logger.log(line);
    };
    res.once('finish', () => finish(false));
    res.once('close', () => finish(!res.writableFinished));
    next();
  }
}
