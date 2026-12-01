import type {
  CorsOptions,
  CorsOptionsDelegate,
} from '@nestjs/common/interfaces/external/cors-options.interface';
import type { Request } from 'express';

/**
 * Cấu hình CORS nằm hoàn toàn trong source (không đọc .env). Đổi domain thì sửa ở đây rồi deploy lại.
 * CORS chỉ quyết định trình duyệt nào đọc được phản hồi, không phải xác thực.
 */

/** Trang web được gọi API tạo cuộc họp kèm tài khoản (`POST /meetings/with-user`, cần thêm X-Api-Key). */
export const SALES_CORS_ORIGINS = ['https://sales.kidoedu.vn'];

/** Route chỉ mở CORS cho SALES_CORS_ORIGINS (so khớp cả preflight OPTIONS). */
const SALES_PATHS = [
  /^\/meetings\/with-user$/,
  /^\/meetings\/[0-9a-f-]{36}\/login-link$/,
];

/**
 * Origin được gọi các route còn lại (FE meeting...). Để trống: cho mọi origin.
 * Ví dụ: ['https://meet.kidoedu.vn'].
 */
export const APP_CORS_ORIGINS: string[] = [];

export function corsOptionsDelegate(
  appOrigins: string[] = APP_CORS_ORIGINS,
): CorsOptionsDelegate<Request> {
  const defaults: CorsOptions = {
    origin: appOrigins.length ? appOrigins : true,
    credentials: true,
  };
  const sales: CorsOptions = { origin: SALES_CORS_ORIGINS };
  return (req, callback) => {
    const path = (req.path ?? req.url ?? '').replace(/\/+$/, '').toLowerCase();
    callback(
      null,
      SALES_PATHS.some((pattern) => pattern.test(path)) ? sales : defaults,
    );
  };
}
