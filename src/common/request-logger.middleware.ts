import { Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Header mang mã request: nhận từ proxy (nếu hợp lệ) hoặc tự sinh, luôn trả lại cho client. */
export const REQUEST_ID_HEADER = 'x-request-id';
const VALID_ID = /^[\w.-]{1,64}$/;
/** Tham số query chứa bí mật (token phát video, api key…) không được ghi ra log. */
const SECRET_PARAM = /token|key|secret|password|signature|code/i;

type LoggedRequest = Request & {
  id?: string;
  user?: { userId?: string; kind?: string };
};

/** Bật mặc định; tắt bằng REQUEST_LOG=false. Khi chạy test (NODE_ENV=test) tắt trừ khi REQUEST_LOG=true. */
export function requestLogEnabled(env: NodeJS.ProcessEnv = process.env) {
  if (env.REQUEST_LOG) return env.REQUEST_LOG.toLowerCase() !== 'false';
  return env.NODE_ENV !== 'test';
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
 * Không ghi body/header Authorization. 5xx → error, 4xx → warn, còn lại → log.
 */
@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');
  private readonly enabled = requestLogEnabled();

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
