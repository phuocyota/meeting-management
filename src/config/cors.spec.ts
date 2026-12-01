import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import type { Request } from 'express';
import { corsOptionsDelegate, SALES_CORS_ORIGINS } from './cors';

const optionsFor = (path: string, appOrigins?: string[]) =>
  new Promise<CorsOptions>((resolve, reject) =>
    corsOptionsDelegate(appOrigins)({ path } as Request, (error, options) =>
      error ? reject(error) : resolve(options),
    ),
  );

describe('corsOptionsDelegate', () => {
  it('route sales chỉ cho sales.kidoedu.vn, không phụ thuộc origin của app', async () => {
    expect(SALES_CORS_ORIGINS).toEqual(['https://sales.kidoedu.vn']);
    for (const path of [
      '/meetings/with-user',
      '/meetings/with-user/',
      '/meetings/3c2e0f1a-5b6c-4d7e-8f90-a1b2c3d4e5f6/login-link',
    ]) {
      expect((await optionsFor(path)).origin).toEqual(SALES_CORS_ORIGINS);
    }
    expect(
      (await optionsFor('/meetings/with-user', ['https://meet.example.com']))
        .origin,
    ).toEqual(SALES_CORS_ORIGINS);
  });

  it('route khác theo danh sách trong source, danh sách trống thì cho mọi origin', async () => {
    expect(await optionsFor('/meetings', [])).toEqual({
      origin: true,
      credentials: true,
    });
    expect(
      (await optionsFor('/meetings', ['https://a.vn', 'https://b.vn'])).origin,
    ).toEqual(['https://a.vn', 'https://b.vn']);
  });
});
