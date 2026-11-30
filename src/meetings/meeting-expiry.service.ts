import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { numberEnv } from '../config/env';
import { MeetingsService } from './meetings.service';

/**
 * Định kỳ kết thúc cuộc họp quá hạn (cuộc họp của tài khoản basic), mỗi MEETING_EXPIRY_SWEEP_SECONDS
 * (mặc định 30 giây). Trong khoảng giữa hai lần quét, API và webhook đã coi cuộc họp quá hạn là kết thúc.
 * MEETING_EXPIRY_SWEEP_SECONDS=0 tắt bộ quét (test).
 */
@Injectable()
export class MeetingExpiryService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(MeetingExpiryService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly meetings: MeetingsService) {}

  onApplicationBootstrap() {
    const seconds = numberEnv('MEETING_EXPIRY_SWEEP_SECONDS', 30);
    if (seconds <= 0) return;
    this.timer = setInterval(() => void this.sweep(), seconds * 1000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async sweep(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const ended = await this.meetings.endExpired();
      if (ended) this.logger.log(`Đã kết thúc ${ended} cuộc họp quá hạn`);
    } catch (error) {
      this.logger.warn(`Không quét được cuộc họp quá hạn: ${String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
