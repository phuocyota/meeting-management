import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import {
  RequestLoggerMiddleware,
  redactUrl,
  requestLogEnabled,
} from './request-logger.middleware';

function fakeResponse(statusCode = 200) {
  const headers: Record<string, string> = {};
  return Object.assign(new EventEmitter(), {
    statusCode,
    writableFinished: false,
    headers,
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
    getHeader: (name: string) => headers[name],
  });
}

describe('RequestLoggerMiddleware', () => {
  const env = process.env.REQUEST_LOG;
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    process.env.REQUEST_LOG = 'true';
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => {
    process.env.REQUEST_LOG = env;
    jest.restoreAllMocks();
  });

  function run(req: Partial<Request> & Record<string, unknown>, status = 200) {
    const res = fakeResponse(status);
    const next = jest.fn() as NextFunction;
    new RequestLoggerMiddleware().use(
      { headers: {}, method: 'GET', path: '/x', ...req } as never,
      res as unknown as Response,
      next,
    );
    expect(next).toHaveBeenCalled();
    return res;
  }

  it('ghi một dòng khi xong, có user, che token, gắn mã request', () => {
    const req = {
      originalUrl: '/recordings/r1/stream?token=abc.def&x=1',
      ip: '10.0.0.1',
      user: { userId: 'u1', kind: 'user' },
    };
    const res = run(req);
    res.headers['content-length'] = '42';
    res.emit('finish');
    res.writableFinished = true;
    res.emit('close');
    expect(log).toHaveBeenCalledTimes(1);
    const line = String((log.mock.calls as unknown[][])[0][0]);
    expect(line).toMatch(
      /^GET \/recordings\/r1\/stream\?token=\*\*\*&x=1 200 [\d.]+ms 42B ip=10\.0\.0\.1 user=u1 rid=[0-9a-f-]{36}$/,
    );
    expect(line).not.toContain('abc.def');
    expect(res.headers['x-request-id']).toBe(line.split('rid=')[1]);
  });

  it('dùng lại x-request-id hợp lệ, bỏ giá trị lạ', () => {
    const ok = run({ headers: { 'x-request-id': 'abc-123' } });
    expect(ok.headers['x-request-id']).toBe('abc-123');
    const bad = run({ headers: { 'x-request-id': 'a b\n' } });
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('4xx là warn, 5xx và client ngắt là error, health thành công không ghi', () => {
    run({ originalUrl: '/meetings/x' }, 404).emit('finish');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(' 404 '));
    run({ originalUrl: '/meetings' }, 500).emit('finish');
    expect(error).toHaveBeenCalledWith(expect.stringContaining(' 500 '));
    run({ originalUrl: '/meetings' }).emit('close');
    expect(error).toHaveBeenCalledWith(expect.stringContaining(' ABORTED '));
    run({ originalUrl: '/health', path: '/health' }).emit('finish');
    expect(log).not.toHaveBeenCalled();
  });

  it('cờ bật/tắt và che query', () => {
    expect(requestLogEnabled({ NODE_ENV: 'production' })).toBe(true);
    expect(requestLogEnabled({ NODE_ENV: 'test' })).toBe(false);
    expect(requestLogEnabled({ NODE_ENV: 'test', REQUEST_LOG: 'true' })).toBe(
      true,
    );
    expect(requestLogEnabled({ REQUEST_LOG: 'false' })).toBe(false);
    expect(redactUrl('/a')).toBe('/a');
    expect(redactUrl('/a?apiKey=s&q=1&access_token=t')).toBe(
      '/a?apiKey=***&q=1&access_token=***',
    );
  });
});
