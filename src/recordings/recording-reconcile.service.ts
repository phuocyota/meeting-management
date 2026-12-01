import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  Inject,
} from '@nestjs/common';
import { EgressStatus } from 'livekit-server-sdk';
import { DataSource, In } from 'typeorm';
import { MeetingRecordingEntity } from '../database/entities/meeting-recording.entity';
import { MeetingEntity } from '../database/entities/meeting.entity';
import { LiveKitEgressService } from '../livekit/livekit-egress.service';
import { meetingOpen } from '../meetings/meeting-limits';
import { parseMeetingRoomName } from '../meetings/meeting-room';
import { recordingConfig } from './recording-config';
import { egressEnded } from './recording-state';
import { RecordingSchedulesService } from './recording-schedules.service';
import { RecordingsService } from './recordings.service';
import {
  RECORDING_STORAGE,
  type RecordingStorage,
} from './storage/recording-storage';

/**
 * Đồng bộ định kỳ với LiveKit (webhook có thể mất, tiến trình có thể khởi động lại giữa chừng):
 * trạng thái egress, egress mồ côi, thời lượng tối đa, giờ tự dừng, dung lượng đĩa, cuộc họp đã kết thúc,
 * và chạy lịch tự ghi hình tới giờ. Mỗi RECORDING_RECONCILE_SECONDS (mặc định 30); 0 tắt (test).
 */
@Injectable()
export class RecordingReconcileService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(RecordingReconcileService.name);
  private timer?: NodeJS.Timeout;
  private first?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly recordings: RecordingsService,
    private readonly schedules: RecordingSchedulesService,
    private readonly egress: LiveKitEgressService,
    @Inject(RECORDING_STORAGE) private readonly storage: RecordingStorage,
  ) {}

  onApplicationBootstrap() {
    const seconds = recordingConfig().reconcileSeconds;
    if (seconds <= 0) return;
    this.first = setTimeout(() => void this.sweep(), 5000);
    this.first.unref();
    this.timer = setInterval(() => void this.sweep(), seconds * 1000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearTimeout(this.first);
    clearInterval(this.timer);
  }

  async sweep(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.step('đồng bộ bản ghi', () => this.syncLive(now));
      await this.step('kiểm tra dung lượng', () => this.diskGuard());
      await this.step('dừng egress mồ côi', () => this.stopOrphans());
      await this.step('chạy lịch ghi hình', async () => {
        const done = await this.schedules.triggerDue(now);
        if (done) this.logger.log('Đã xử lý ' + done + ' lịch ghi hình');
      });
    } finally {
      this.running = false;
    }
  }

  private async step(name: string, run: () => Promise<void>) {
    try {
      await run();
    } catch (error) {
      this.logger.warn('Không ' + name + ' được: ' + String(error));
    }
  }

  private async syncLive(now: Date) {
    const config = recordingConfig();
    for (const rec of await this.recordings.liveRecordings()) {
      let current: MeetingRecordingEntity | null = rec;
      if (rec.egressId) {
        const [info] = await this.egress.list({ egressId: rec.egressId });
        if (!info) {
          await this.recordings.finalizeLost(rec.id, 'EGRESS_LOST');
          continue;
        }
        current =
          (await this.recordings.applyEgressInfo(info, {
            type: 'reconcile',
          })) ?? rec;
        // Đã yêu cầu dừng mà egress vẫn chạy (stopEgress lần trước lỗi): dừng lại.
        if (
          current.status === 'stopping' &&
          !egressEnded(info.status) &&
          info.status !== EgressStatus.EGRESS_ENDING
        ) {
          await this.recordings.stopEgress(current);
        }
      } else if (+now - +rec.requestedAt > config.startTimeoutMs) {
        // Chưa lưu được egress_id: applyEgressInfo khớp egress của phòng theo đường dẫn file (chứa recordingId).
        let matched: MeetingRecordingEntity | null = null;
        for (const info of await this.egress.list({ roomName: rec.roomName })) {
          const applied = await this.recordings.applyEgressInfo(info, {
            type: 'reconcile',
          });
          if (applied?.id === rec.id) {
            matched = applied;
            break;
          }
        }
        if (!matched) {
          await this.recordings.finalizeLost(rec.id, 'EGRESS_START_TIMEOUT');
          continue;
        }
        current = matched;
      }
      if (!current || !['starting', 'active'].includes(current.status))
        continue;
      const meeting = await this.dataSource
        .getRepository(MeetingEntity)
        .findOneBy({ id: current.meetingId });
      const startedMs = +(current.startedAt ?? current.requestedAt);
      if (!meeting || !meetingOpen(meeting, +now)) {
        await this.recordings.stopInternal(current.id, 'meeting_ended');
      } else if (current.stopAt && +current.stopAt <= +now) {
        await this.recordings.stopInternal(current.id, 'scheduled_end');
      } else if (
        config.maxDurationMs > 0 &&
        +now - startedMs >= config.maxDurationMs
      ) {
        await this.recordings.stopInternal(current.id, 'max_duration');
      }
    }
  }

  private async diskGuard() {
    const config = recordingConfig();
    const free = await this.storage.freeBytes();
    if (free === null || free >= config.stopFreeBytes) return;
    const active = await this.dataSource
      .getRepository(MeetingRecordingEntity)
      .find({
        where: { status: In(['starting', 'active']) },
      });
    for (const rec of active) {
      this.logger.error(
        'Sắp hết dung lượng (' + free + ' byte trống): dừng ghi hình ' + rec.id,
      );
      await this.recordings.stopInternal(rec.id, 'disk_low');
    }
  }

  /** Egress đang chạy ở phòng meeting mà DB không biết (ví dụ ghi tay bằng lk CLI, hoặc dữ liệu mất). */
  private async stopOrphans() {
    if (!recordingConfig().enabled) return;
    const active = await this.egress.list({ active: true });
    const meetingEgress = active.filter((info) =>
      parseMeetingRoomName(info.roomName),
    );
    if (!meetingEgress.length) return;
    const known = await this.dataSource
      .getRepository(MeetingRecordingEntity)
      .find({
        select: { egressId: true, id: true },
        where: { egressId: In(meetingEgress.map((info) => info.egressId)) },
      });
    const knownIds = new Set(known.map((rec) => rec.egressId));
    for (const info of meetingEgress) {
      if (knownIds.has(info.egressId)) continue;
      // Có thể là bản ghi vừa bắt đầu mà chưa kịp lưu egress_id: để applyEgressInfo khớp theo đường dẫn file.
      const matched = await this.recordings.applyEgressInfo(info, {
        type: 'reconcile',
      });
      if (matched) continue;
      this.logger.warn(
        'Dừng egress mồ côi ' + info.egressId + ' ở phòng ' + info.roomName,
      );
      await this.egress.stop(info.egressId);
    }
  }
}
