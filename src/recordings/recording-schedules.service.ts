import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, LessThanOrEqual } from 'typeorm';
import type { MeetingUser } from '../auth/auth.types';
import {
  MeetingRecordingScheduleEntity,
  type RecordingScheduleStatus,
} from '../database/entities/meeting-recording-schedule.entity';
import { MeetingEntity } from '../database/entities/meeting.entity';
import { meetingOpen } from '../meetings/meeting-limits';
import { recordingConfig, type RecordingLayout } from './recording-config';
import { RecordingError, recordingError } from './recording-errors';
import { RecordingNotifier } from './recording-notifier';
import { toScheduleView } from './recording-view';
import { RecordingsService } from './recordings.service';

const MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
/** Lỗi tạm thời: thử lại ở lần quét sau cho tới hết thời gian chờ (RECORDING_SCHEDULE_GRACE_MINUTES). */
const RETRYABLE = new Set([
  'ROOM_NOT_STARTED',
  'RECORDING_CONCURRENCY_LIMIT',
  'EGRESS_UNAVAILABLE',
  'RECORDING_DISK_FULL',
]);

export interface CreateScheduleInput {
  /** Mặc định: giờ bắt đầu đã hẹn của cuộc họp. */
  startAt?: Date;
  durationMinutes?: number;
  layout?: RecordingLayout;
}

/**
 * Hẹn tự ghi hình: tới giờ hẹn (thường là giờ cuộc họp đã lên lịch bắt đầu), nếu phòng đã có người thì
 * tự bắt đầu ghi; có thời lượng thì tự dừng. Mỗi cuộc họp tối đa một lịch đang chờ.
 */
@Injectable()
export class RecordingSchedulesService {
  private readonly logger = new Logger(RecordingSchedulesService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly recordings: RecordingsService,
    private readonly notifier: RecordingNotifier,
  ) {}

  async create(
    user: MeetingUser,
    meetingId: string,
    input: CreateScheduleInput,
  ) {
    const config = recordingConfig();
    if (!config.enabled) {
      throw recordingError(
        403,
        'RECORDING_DISABLED',
        'Tính năng ghi hình đang tắt',
      );
    }
    const now = Date.now();
    const schedule = await this.dataSource.transaction(async (m) => {
      const meeting = await this.recordings.lockOpenMeeting(m, meetingId);
      await this.recordings.assertCanStart(
        m,
        meeting,
        {
          meetingId,
          actorId: user.userId,
          actorName: user.name,
          adminCheck: true,
        },
        config,
      );
      const startAt = input.startAt ?? meeting.scheduledAt;
      if (!startAt) {
        throw new BadRequestException(
          'Chọn giờ bắt đầu ghi hình (cuộc họp chưa lên lịch)',
        );
      }
      if (+startAt <= now)
        throw new BadRequestException('Giờ bắt đầu ghi hình phải ở tương lai');
      if (+startAt > now + MAX_AHEAD_MS) {
        throw new BadRequestException('Chỉ hẹn ghi hình trước tối đa 1 năm');
      }
      if (meeting.expiresAt && +startAt >= +meeting.expiresAt) {
        throw new BadRequestException(
          'Cuộc họp đã hết hạn trước giờ hẹn ghi hình',
        );
      }
      const repo = m.getRepository(MeetingRecordingScheduleEntity);
      if (await repo.existsBy({ meetingId, status: 'scheduled' })) {
        throw recordingError(
          409,
          'RECORDING_SCHEDULE_EXISTS',
          'Cuộc họp đã có lịch tự ghi hình; huỷ lịch cũ trước khi tạo lịch mới',
        );
      }
      const schedule = repo.create({
        id: randomUUID(),
        meetingId,
        startAt,
        durationMinutes: input.durationMinutes ?? null,
        layout: input.layout ?? config.layout,
        status: 'scheduled',
        createdBy: user.userId,
        createdByName: user.name,
        recordingId: null,
        attempts: 0,
        lastError: null,
        cancelledBy: null,
      });
      await repo.insert(schedule);
      return schedule;
    });
    await this.notifier.scheduleChanged(meetingId, schedule);
    return toScheduleView(schedule);
  }

  async list(user: MeetingUser, meetingId: string) {
    const meeting = await this.dataSource
      .getRepository(MeetingEntity)
      .findOneBy({ id: meetingId });
    if (!meeting) throw new NotFoundException('Cuộc họp không tồn tại');
    await this.recordings.assertMeetingAdmin(
      this.dataSource.manager,
      meetingId,
      user.userId,
    );
    const schedules = await this.dataSource
      .getRepository(MeetingRecordingScheduleEntity)
      .find({
        where: { meetingId },
        order: { startAt: 'DESC' },
      });
    return { items: schedules.map(toScheduleView) };
  }

  async cancel(user: MeetingUser, meetingId: string, scheduleId: string) {
    const schedule = await this.dataSource.transaction(async (m) => {
      await this.recordings.assertMeetingAdmin(m, meetingId, user.userId);
      const repo = m.getRepository(MeetingRecordingScheduleEntity);
      const schedule = await repo.findOne({
        where: { id: scheduleId, meetingId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!schedule) throw new NotFoundException('Lịch ghi hình không tồn tại');
      if (schedule.status === 'cancelled') return null;
      if (schedule.status !== 'scheduled') {
        throw recordingError(
          409,
          'RECORDING_SCHEDULE_NOT_PENDING',
          'Lịch ghi hình đã chạy hoặc đã kết thúc',
        );
      }
      schedule.status = 'cancelled';
      schedule.cancelledBy = user.userId;
      await repo.save(schedule);
      return schedule;
    });
    if (schedule) await this.notifier.scheduleChanged(meetingId, null);
    const current = await this.dataSource
      .getRepository(MeetingRecordingScheduleEntity)
      .findOneByOrFail({ id: scheduleId });
    return toScheduleView(current);
  }

  /** Chạy các lịch tới giờ; gọi từ bộ quét định kỳ. Trả số lịch đã xử lý xong (bắt đầu/bỏ qua/lỗi). */
  async triggerDue(now = new Date()): Promise<number> {
    const due = await this.dataSource
      .getRepository(MeetingRecordingScheduleEntity)
      .find({
        where: { status: 'scheduled', startAt: LessThanOrEqual(now) },
        order: { startAt: 'ASC' },
      });
    let done = 0;
    for (const schedule of due) {
      if (await this.trigger(schedule, now)) done++;
    }
    return done;
  }

  private async trigger(
    schedule: MeetingRecordingScheduleEntity,
    now: Date,
  ): Promise<boolean> {
    const config = recordingConfig();
    const meeting = await this.dataSource
      .getRepository(MeetingEntity)
      .findOneBy({ id: schedule.meetingId });
    if (!meeting || !meetingOpen(meeting, +now)) {
      return this.finish(schedule, 'skipped', 'MEETING_ENDED');
    }
    const stopAt = schedule.durationMinutes
      ? new Date(+schedule.startAt + schedule.durationMinutes * 60_000)
      : null;
    if (stopAt && +stopAt <= +now)
      return this.finish(schedule, 'skipped', 'WINDOW_PASSED');
    try {
      const { recording } = await this.recordings.begin({
        meetingId: schedule.meetingId,
        actorId: schedule.createdBy,
        actorName: schedule.createdByName,
        layout: schedule.layout as RecordingLayout,
        stopAt,
        adminCheck: false,
      });
      return this.finish(schedule, 'started', null, recording.id);
    } catch (error) {
      const code = error instanceof RecordingError ? error.code : 'ERROR';
      if (!(error instanceof RecordingError)) {
        this.logger.warn(
          'Lịch ghi hình ' + schedule.id + ' lỗi: ' + String(error),
        );
      }
      const withinGrace = +now < +schedule.startAt + config.scheduleGraceMs;
      if (RETRYABLE.has(code) && withinGrace) {
        await this.dataSource
          .getRepository(MeetingRecordingScheduleEntity)
          .update(
            { id: schedule.id, status: 'scheduled' },
            { attempts: schedule.attempts + 1, lastError: code },
          );
        return false;
      }
      return this.finish(
        schedule,
        code === 'ROOM_NOT_STARTED' ? 'skipped' : 'failed',
        code,
      );
    }
  }

  private async finish(
    schedule: MeetingRecordingScheduleEntity,
    status: RecordingScheduleStatus,
    lastError: string | null,
    recordingId: string | null = null,
  ) {
    const result = await this.dataSource
      .getRepository(MeetingRecordingScheduleEntity)
      .update(
        { id: schedule.id, status: 'scheduled' },
        { status, lastError, recordingId, attempts: schedule.attempts + 1 },
      );
    if (result.affected) {
      this.logger.log(
        'Lịch ghi hình ' +
          schedule.id +
          ': ' +
          status +
          (lastError ? ' (' + lastError + ')' : ''),
      );
      await this.notifier.scheduleChanged(schedule.meetingId, null);
    }
    return true;
  }
}
