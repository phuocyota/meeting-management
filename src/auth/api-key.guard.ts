import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

export const SALES_API_KEY_HEADER = 'x-api-key';

/**
 * Xác thực hệ thống ngoài (sales.kidoedu.vn) bằng khóa bí mật `MEETING_SALES_API_KEY` gửi qua header
 * `X-Api-Key`. Dùng cùng `@Public()` để bỏ qua token đăng nhập. Header Origin không dùng để xác thực
 * vì ai cũng giả được; CORS chỉ quyết định trình duyệt nào đọc được phản hồi.
 */
@Injectable()
export class SalesApiKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expected = process.env.MEETING_SALES_API_KEY?.trim();
    if (!expected) {
      throw new ServiceUnavailableException(
        'Chưa cấu hình MEETING_SALES_API_KEY',
      );
    }
    const header = context.switchToHttp().getRequest<Request>().headers[
      SALES_API_KEY_HEADER
    ];
    const given = typeof header === 'string' ? header.trim() : '';
    // So sánh băm để độ dài khác nhau không lộ qua thời gian phản hồi.
    const digest = (value: string) =>
      createHash('sha256').update(value).digest();
    if (!given || !timingSafeEqual(digest(given), digest(expected))) {
      throw new UnauthorizedException('API key không hợp lệ');
    }
    return true;
  }
}
