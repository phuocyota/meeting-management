import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type EgressInfo, EgressStatus } from 'livekit-server-sdk';
import {
  DataSource,
  type EntityManager,
  type FindOptionsWhere,
  In,
  IsNull,
  LessThan,
  Between,
  MoreThanOrEqual,
  LessThanOrEqual,
  Not,
} from 'typeorm';
import { isGuest, isSystemAdmin, type MeetingUser } from '../auth/auth.types';
import {
  isAdminRole,
  MeetingMemberEntity,
} from '../database/entities/meeting-member.entity';
import {
  MeetingRecordingEventEntity,
  type RecordingEventDetail,
} from '../database/entities/meeting-recording-event.entity';
import { MeetingRecordingScheduleEntity } from '../database/entities/meeting-recording-schedule.entity';
import { MeetingRecordingEntity } from '../database/entities/meeting-recording.entity';
import { MeetingEntity } from '../database/entities/meeting.entity';
import { UserEntity } from '../database/entities/user.entity';
import { LiveKitEgressService } from '../livekit/livekit-egress.service';
import { LiveKitService } from '../livekit/livekit.service';
import { meetingOpen } from '../meetings/meeting-limits';
import {
  isHumanParticipant,
  meetingRoomName,
  parseMeetingRoomName,
} from '../meetings/meeting-room';
import {
  recordingConfig,
  type RecordingConfig,
  type RecordingLayout,
} from './recording-config';
import { recordingError } from './recording-errors';
import { RecordingNotifier } from './recording-notifier';
import {
  egressEnded,
  isLive,
  isStale,
  LIVE_STATUSES,
  nanosToDate,
  nextStatus,
  type RecordingStatus,
} from './recording-state';
import {
  type RecordingSummary,
  type RecordingView,
  toRecordingView,
  toScheduleView,
  toSummary,
} from './recording-view';
import {
  signPlaybackToken,
  type PlaybackPurpose,
  verifyPlaybackToken,
} from './playback-token';
import {
  RECORDING_STORAGE,
  type RecordingStorage,
  recordingIdFromPath,
  recordingKey,
} from './storage/recording-storage';

const NOT_FOUND = 'Cuộc họp không tồn tại';
const ENDED = 'Cuộc họp đã kết thúc';
const RECORDING_NOT_FOUND = 'Bản ghi không tồn tại';
/** Khóa advisory tuần tự hóa mọi lệnh bắt đầu ghi (giới hạn đồng thời toàn hệ thống). */
const START_LOCK_KEY = 7342001;

export interface BeginInput {
  meetingId: string;
  actorId: string;
  actorName: string | null;
  layout?: RecordingLayout;
  stopAt?: Date | null;
  /** true: actor phải là chủ trì/đồng chủ trì (bấm tay); false: lịch tự ghi do hệ thống chạy. */
  adminCheck: boolean;
}

export interface ListRecordingsQuery {
  status?: RecordingStatus;
  meetingId?: string;
  ownerId?: string;
  from?: Date;
  to?: Date;
  limit?: number;
  cursor?: string;
}

const isUniqueViolation = (error: unknown) => {
  const e = error as { code?: string; driverError?: { code?: string } };
  return e?.code === '23505' || e?.driverError?.code === '23505';
};

/** Đường dẫn file trong request egress (chứa recordingId). */
function egressFilepath(info: EgressInfo): string | undefined {
  const request = info.request;
  if (request?.case === 'roomComposite') {
    const value = request.value;
    const output = value.output;
    return (
      value.fileOutputs?.[0]?.filepath ||
      (output?.case === 'file' ? output.value.filepath : undefined)
    );
  }
  return info.fileResults?.[0]?.filename;
}

/**
 * Ghi hình cuộc họp bằng Room Composite Egress → MP4.
 * Như MeetingsService: transaction ngắn khóa dòng, commit rồi mới gọi LiveKit (không gọi hệ thống ngoài khi giữ khóa).
 * Trạng thái chỉ đi tiến (recording-state.ts); webhook, API và reconciliation dùng chung applyEgressInfo.
 */
@Injectable()
export class RecordingsService {
  private readonly logger = new Logger(RecordingsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly livekit: LiveKitService,
    private readonly egress: LiveKitEgressService,
    private readonly notifier: RecordingNotifier,
    @Inject(RECORDING_STORAGE) private readonly storage: RecordingStorage,
  ) {}

  // ---- trạng thái trong phòng ----

  async current(user: MeetingUser, meetingId: string) {
    const meeting = await this.dataSource
      .getRepository(MeetingEntity)
      .findOneBy({ id: meetingId });
    if (!meeting) throw new NotFoundException(NOT_FOUND);
    if (!meetingOpen(meeting)) throw new NotFoundException(ENDED);
    const member = await this.dataSource
      .getRepository(MeetingMemberEntity)
      .findOneBy({ meetingId, userId: user.userId });
    if (member?.status !== 'admitted') {
      throw new ForbiddenException('Bạn chưa được vào cuộc họp này');
    }
    const config = recordingConfig();
    const [recording, schedule] = await Promise.all([
      this.dataSource.getRepository(MeetingRecordingEntity).findOne({
        where: { meetingId, status: In(LIVE_STATUSES) },
      }),
      this.dataSource.getRepository(MeetingRecordingScheduleEntity).findOne({
        where: { meetingId, status: 'scheduled' },
      }),
    ]);
    const canManage =
      config.enabled &&
      isAdminRole(member.role) &&
      (await this.hostAllowed(this.dataSource.manager, meeting, config));
    return {
      enabled: config.enabled,
      canManage,
      recording: recording ? toSummary(recording) : null,
      schedule: schedule ? toScheduleView(schedule) : null,
    };
  }

  // ---- bắt đầu / dừng ----

  start(user: MeetingUser, meetingId: string, layout?: RecordingLayout) {
    return this.begin({
      meetingId,
      actorId: user.userId,
      actorName: user.name,
      layout,
      adminCheck: true,
    });
  }

  /** Bắt đầu ghi (bấm tay hoặc lịch tự ghi). Cuộc họp đã có bản ghi đang chạy thì trả bản ghi đó (created=false). */
  async begin(
    input: BeginInput,
  ): Promise<{ recording: RecordingSummary; created: boolean }> {
    const config = recordingConfig();
    if (!config.enabled) {
      throw recordingError(
        403,
        'RECORDING_DISABLED',
        'Tính năng ghi hình đang tắt',
      );
    }
    // Kiểm nhanh (không khóa) để lỗi quyền không phải đợi LiveKit; transaction bên dưới kiểm lại.
    const preview = await this.dataSource
      .getRepository(MeetingEntity)
      .findOneBy({ id: input.meetingId });
    if (!preview) throw new NotFoundException(NOT_FOUND);
    if (!meetingOpen(preview)) throw new NotFoundException(ENDED);
    await this.assertCanStart(this.dataSource.manager, preview, input, config);
    const running = await this.dataSource
      .getRepository(MeetingRecordingEntity)
      .findOne({
        where: { meetingId: input.meetingId, status: In(LIVE_STATUSES) },
      });
    if (running) return { recording: toSummary(running), created: false };

    const free = await this.storage.freeBytes();
    if (free === null || free < config.minFreeBytes) {
      throw recordingError(
        507,
        'RECORDING_DISK_FULL',
        'Không đủ dung lượng lưu bản ghi',
      );
    }
    const participants = await this.livekit.listParticipants(preview.roomName);
    if (!participants.some((info) => isHumanParticipant(info))) {
      throw recordingError(
        409,
        'ROOM_NOT_STARTED',
        'Phòng họp chưa có ai, chưa ghi hình được',
      );
    }

    let result: { recording: MeetingRecordingEntity; created: boolean };
    try {
      result = await this.dataSource.transaction(async (m) => {
        await m.query('SELECT pg_advisory_xact_lock(' + START_LOCK_KEY + ')');
        const meeting = await this.lockOpenMeeting(m, input.meetingId);
        await this.assertCanStart(m, meeting, input, config);
        const repo = m.getRepository(MeetingRecordingEntity);
        const existing = await repo.findOne({
          where: { meetingId: meeting.id, status: In(LIVE_STATUSES) },
        });
        if (existing) return { recording: existing, created: false };
        if (
          (await repo.count({ where: { status: In(LIVE_STATUSES) } })) >=
          config.maxConcurrent
        ) {
          throw recordingError(
            409,
            'RECORDING_CONCURRENCY_LIMIT',
            'Hệ thống đang ghi hình tối đa số cuộc họp cho phép, thử lại sau',
          );
        }
        if (config.userQuotaBytes > 0) {
          const done = await repo.find({
            select: { sizeBytes: true },
            where: { ownerId: meeting.hostId, status: 'completed' },
          });
          const used = done.reduce(
            (sum, row) => sum + Number(row.sizeBytes ?? 0),
            0,
          );
          if (used >= config.userQuotaBytes) {
            throw recordingError(
              409,
              'RECORDING_QUOTA_EXCEEDED',
              'Đã hết dung lượng lưu bản ghi của chủ trì; hãy xoá bớt bản ghi cũ',
            );
          }
        }
        const id = randomUUID();
        const recording = repo.create({
          id,
          meetingId: meeting.id,
          roomName: meeting.roomName,
          ownerId: meeting.hostId,
          egressId: null,
          status: 'starting',
          layout: input.layout ?? config.layout,
          storageKind: this.storage.kind,
          storageKey: recordingKey(meeting.id, id),
          sizeBytes: null,
          durationMs: null,
          startedBy: input.actorId,
          startedByName: input.actorName,
          stoppedBy: null,
          stoppedReason: null,
          stopAt: input.stopAt ?? null,
          requestedAt: new Date(),
          startedAt: null,
          endedAt: null,
          egressStatus: null,
          egressUpdatedAt: null,
          errorCode: null,
          errorMessage: null,
          deletedAt: null,
          deletedBy: null,
        });
        await repo.insert(recording);
        await this.log(
          m,
          id,
          input.adminCheck ? 'start' : 'scheduled_start',
          input.actorId,
        );
        return { recording, created: true };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Hai lệnh cùng lúc: index uq_meeting_recordings_active chặn bản thứ hai.
      const existing = await this.dataSource
        .getRepository(MeetingRecordingEntity)
        .findOne({
          where: { meetingId: input.meetingId, status: In(LIVE_STATUSES) },
        });
      if (!existing) throw error;
      return { recording: toSummary(existing), created: false };
    }
    if (!result.created)
      return { recording: toSummary(result.recording), created: false };

    const recording = result.recording;
    await this.notifier.changed(recording);
    let info: EgressInfo;
    try {
      info = await this.egress.startRoomComposite(
        recording.roomName,
        this.storage.egressOutput(recording.storageKey),
        recording.layout,
        config.preset,
      );
    } catch (error) {
      await this.markFailed(recording.id, 'EGRESS_START_FAILED', String(error));
      throw recordingError(
        503,
        'EGRESS_UNAVAILABLE',
        'Không bắt đầu ghi hình được, thử lại sau',
      );
    }
    await this.dataSource
      .getRepository(MeetingRecordingEntity)
      .update(
        { id: recording.id, egressId: IsNull() },
        { egressId: info.egressId },
      );
    const applied = await this.applyEgressInfo(info, {
      type: 'start_response',
    });
    const fresh =
      applied ??
      (await this.dataSource
        .getRepository(MeetingRecordingEntity)
        .findOneByOrFail({ id: recording.id }));
    return { recording: toSummary(fresh), created: true };
  }

  async stop(user: MeetingUser, meetingId: string, recordingId: string) {
    const recording = await this.dataSource.transaction(async (m) => {
      const meeting = await m
        .getRepository(MeetingEntity)
        .findOneBy({ id: meetingId });
      if (!meeting) throw new NotFoundException(NOT_FOUND);
      await this.assertMeetingAdmin(m, meetingId, user.userId);
      const rec = await m.getRepository(MeetingRecordingEntity).findOne({
        where: { id: recordingId, meetingId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rec) throw new NotFoundException(RECORDING_NOT_FOUND);
      return this.markStopping(m, rec, user.userId, 'user');
    });
    return { recording: toSummary(await this.afterStopping(recording)) };
  }

  /** Dừng do hệ thống (hết thời lượng, đầy đĩa, cuộc họp kết thúc, lịch tự ghi hết giờ). */
  async stopInternal(recordingId: string, reason: string) {
    const recording = await this.dataSource.transaction(async (m) => {
      const rec = await m.getRepository(MeetingRecordingEntity).findOne({
        where: { id: recordingId },
        lock: { mode: 'pessimistic_write' },
      });
      return rec ? this.markStopping(m, rec, null, reason) : null;
    });
    if (recording) await this.afterStopping(recording);
  }

  private async markStopping(
    m: EntityManager,
    rec: MeetingRecordingEntity,
    actorId: string | null,
    reason: string,
  ) {
    if (rec.status !== 'starting' && rec.status !== 'active')
      return { rec, changed: false };
    rec.status = 'stopping';
    rec.stoppedBy = actorId;
    rec.stoppedReason = reason;
    await m.getRepository(MeetingRecordingEntity).save(rec);
    await this.log(m, rec.id, 'stop', actorId, { reason });
    return { rec, changed: true };
  }

  /** Sau commit: báo phòng rồi gọi stopEgress. Lỗi LiveKit chỉ log, reconciliation sẽ dừng lại sau. */
  private async afterStopping({
    rec,
    changed,
  }: {
    rec: MeetingRecordingEntity;
    changed: boolean;
  }) {
    if (!changed) return rec;
    await this.notifier.changed(rec);
    return (await this.stopEgress(rec)) ?? rec;
  }

  async stopEgress(rec: MeetingRecordingEntity) {
    if (!rec.egressId) return null;
    try {
      const info = await this.egress.stop(rec.egressId);
      return info
        ? await this.applyEgressInfo(info, { type: 'stop_response' })
        : null;
    } catch (error) {
      this.logger.warn(
        'Chưa dừng được egress ' + rec.egressId + ': ' + String(error),
      );
      return null;
    }
  }

  // ---- đồng bộ trạng thái egress (webhook, phản hồi API, reconciliation) ----

  /**
   * Áp EgressInfo lên bản ghi. Bỏ qua: phòng không phải meeting, sự kiện trùng (eventId), sự kiện cũ hơn.
   * Trả bản ghi sau khi áp (null nếu không khớp bản ghi nào).
   */
  async applyEgressInfo(
    info: EgressInfo | undefined,
    options: { type: string; eventId?: string },
  ): Promise<MeetingRecordingEntity | null> {
    if (!info?.egressId || !parseMeetingRoomName(info.roomName)) return null;
    const outcome = await this.dataSource.transaction(async (m) => {
      const events = m.getRepository(MeetingRecordingEventEntity);
      if (options.eventId && (await events.existsBy({ id: options.eventId }))) {
        return { rec: null, changed: false };
      }
      const repo = m.getRepository(MeetingRecordingEntity);
      let rec = await repo.findOne({
        where: { egressId: info.egressId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rec) {
        // Webhook tới trước khi kịp lưu egress_id (hoặc tiến trình dừng giữa chừng): khớp theo đường dẫn file.
        const id = recordingIdFromPath(egressFilepath(info));
        const candidate = id
          ? await repo.findOne({
              where: { id },
              lock: { mode: 'pessimistic_write' },
            })
          : null;
        if (candidate && candidate.egressId === null) {
          candidate.egressId = info.egressId;
          rec = candidate;
        }
      }
      if (rec && rec.roomName !== info.roomName) {
        this.logger.warn(
          'Egress ' + info.egressId + ' không thuộc phòng ' + rec.roomName,
        );
        rec = null;
      }
      if (options.eventId) {
        await events.insert({
          id: options.eventId,
          recordingId: rec?.id ?? null,
          type: options.type,
          actorId: null,
          egressStatus: EgressStatus[info.status] ?? String(info.status),
          detail: { egressId: info.egressId, roomName: info.roomName },
        });
      }
      if (!rec) return { rec: null, changed: false };
      if (isStale(rec.egressUpdatedAt, info.updatedAt)) {
        await repo.save(rec);
        return { rec, changed: false };
      }
      let fileReady = false;
      let size: number | null = null;
      if (egressEnded(info.status)) {
        const file = await this.storage.stat(rec.storageKey).catch(() => null);
        fileReady = !!file && file.size > 0;
        size = file?.size ?? null;
      }
      const next = nextStatus(rec.status, info.status, fileReady);
      rec.egressStatus = EgressStatus[info.status] ?? String(info.status);
      if (info.updatedAt) rec.egressUpdatedAt = info.updatedAt.toString();
      rec.startedAt = rec.startedAt ?? nanosToDate(info.startedAt);
      if (next) {
        rec.status = next.status;
        if (next.errorCode) rec.errorCode = next.errorCode;
        if (next.status === 'completed' || next.status === 'failed') {
          this.finish(rec, next.status, nanosToDate(info.endedAt), size, info);
        }
      }
      await repo.save(rec);
      return { rec, changed: next !== null };
    });
    if (outcome.changed && outcome.rec)
      await this.notifier.changed(outcome.rec);
    return outcome.rec;
  }

  private finish(
    rec: MeetingRecordingEntity,
    status: 'completed' | 'failed',
    endedAt: Date | null,
    size: number | null,
    info?: EgressInfo,
  ) {
    rec.endedAt = endedAt ?? new Date();
    rec.stoppedReason =
      rec.stoppedReason ??
      (status === 'failed' ? 'egress_failed' : 'egress_ended');
    if (info?.error) rec.errorMessage = info.error.slice(0, 1000);
    if (size !== null) rec.sizeBytes = String(size);
    const duration = info?.fileResults?.[0]?.duration;
    if (duration) rec.durationMs = String(duration / 1_000_000n);
    else if (rec.startedAt)
      rec.durationMs = String(Math.max(0, +rec.endedAt - +rec.startedAt));
  }

  /** Kết thúc bản ghi khi egress không còn (mất dấu): có file thì completed, không thì failed. */
  async finalizeLost(recordingId: string, errorCode: string) {
    const rec = await this.dataSource.transaction(async (m) => {
      const rec = await m.getRepository(MeetingRecordingEntity).findOne({
        where: { id: recordingId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rec || !isLive(rec.status)) return null;
      const file = await this.storage.stat(rec.storageKey).catch(() => null);
      const ok = !!file && file.size > 0;
      rec.status = ok ? 'completed' : 'failed';
      if (!ok) rec.errorCode = errorCode;
      this.finish(rec, rec.status, null, file?.size ?? null);
      await m.getRepository(MeetingRecordingEntity).save(rec);
      await this.log(m, rec.id, 'reconcile', null, { errorCode });
      return rec;
    });
    if (rec) await this.notifier.changed(rec);
  }

  async markFailed(recordingId: string, errorCode: string, message: string) {
    const rec = await this.dataSource.transaction(async (m) => {
      const rec = await m.getRepository(MeetingRecordingEntity).findOne({
        where: { id: recordingId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rec || !isLive(rec.status)) return null;
      rec.status = 'failed';
      rec.errorCode = errorCode;
      rec.errorMessage = message.slice(0, 1000);
      rec.endedAt = new Date();
      rec.stoppedReason = rec.stoppedReason ?? 'egress_failed';
      await m.getRepository(MeetingRecordingEntity).save(rec);
      return rec;
    });
    if (rec) await this.notifier.changed(rec);
  }

  liveRecordings() {
    return this.dataSource.getRepository(MeetingRecordingEntity).find({
      where: { status: In(LIVE_STATUSES) },
    });
  }

  // ---- xem lại ----

  async listForMeeting(
    user: MeetingUser,
    meetingId: string,
    status?: RecordingStatus,
  ) {
    this.assertAccount(user);
    const meeting = await this.dataSource
      .getRepository(MeetingEntity)
      .findOneBy({ id: meetingId });
    if (!meeting) throw new NotFoundException(NOT_FOUND);
    const recordings = await this.dataSource
      .getRepository(MeetingRecordingEntity)
      .find({
        where: { meetingId, status: status ?? Not('deleted') },
        order: { createdAt: 'DESC' },
      });
    const visible = recordings.filter((rec) =>
      this.canView(user, rec, meeting),
    );
    if (!visible.length && !this.canView(user, null, meeting)) {
      throw new NotFoundException(NOT_FOUND);
    }
    return { items: visible.map((rec) => this.view(user, rec, meeting.title)) };
  }

  async listMine(user: MeetingUser, query: ListRecordingsQuery) {
    this.assertAccount(user);
    const admin = isSystemAdmin(user);
    // Chỉ thêm điều kiện có giá trị: TypeORM không nhận undefined trong where.
    const where: FindOptionsWhere<MeetingRecordingEntity> = {
      status: query.status ?? Not('deleted'),
    };
    const ownerId = admin ? query.ownerId : user.userId;
    if (ownerId) where.ownerId = ownerId;
    if (query.meetingId) where.meetingId = query.meetingId;
    if (query.from && query.to)
      where.requestedAt = Between(query.from, query.to);
    else if (query.from) where.requestedAt = MoreThanOrEqual(query.from);
    else if (query.to) where.requestedAt = LessThanOrEqual(query.to);
    if (query.cursor) {
      const before = new Date(query.cursor);
      if (!Number.isNaN(+before)) where.createdAt = LessThan(before);
    }
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const rows = await this.dataSource
      .getRepository(MeetingRecordingEntity)
      .find({
        where,
        order: { createdAt: 'DESC' },
        take: limit + 1,
      });
    const page = rows.slice(0, limit);
    const titles = await this.meetingTitles(page.map((rec) => rec.meetingId));
    return {
      items: page.map((rec) =>
        this.view(user, rec, titles.get(rec.meetingId) ?? null),
      ),
      nextCursor:
        rows.length > limit
          ? page[page.length - 1].createdAt.toISOString()
          : null,
    };
  }

  async detail(
    user: MeetingUser,
    meetingId: string,
    recordingId: string,
  ): Promise<RecordingView> {
    const { rec, meeting } = await this.viewable(user, meetingId, recordingId);
    return this.view(user, rec, meeting.title);
  }

  async playbackUrl(
    user: MeetingUser,
    meetingId: string,
    recordingId: string,
    purpose: PlaybackPurpose,
  ) {
    const { rec } = await this.viewable(user, meetingId, recordingId);
    if (rec.status !== 'completed') {
      throw recordingError(
        409,
        'RECORDING_NOT_READY',
        'Bản ghi chưa sẵn sàng để xem',
      );
    }
    if (!(await this.storage.stat(rec.storageKey))) {
      await this.dataSource
        .getRepository(MeetingRecordingEntity)
        .update(
          { id: rec.id, status: 'completed' },
          { status: 'failed', errorCode: 'RECORDING_FILE_MISSING' },
        );
      throw recordingError(
        404,
        'RECORDING_FILE_MISSING',
        'Không còn file của bản ghi',
      );
    }
    const { token, expiresAt } = signPlaybackToken(
      { sub: user.userId, rid: rec.id, purpose },
      recordingConfig().playbackTtlSeconds,
    );
    await this.log(this.dataSource.manager, rec.id, purpose, user.userId);
    const action = purpose === 'download' ? 'download' : 'stream';
    return {
      url:
        '/recordings/' +
        rec.id +
        '/' +
        action +
        '?token=' +
        encodeURIComponent(token),
      expiresAt,
    };
  }

  /** Mở file cho endpoint phát/tải (token đã ký bởi playbackUrl). */
  async openForPlayback(
    recordingId: string,
    token: string | undefined,
    purpose: PlaybackPurpose,
  ) {
    const claims = verifyPlaybackToken(token);
    if (!claims || claims.rid !== recordingId || claims.purpose !== purpose) {
      throw recordingError(
        401,
        'PLAYBACK_TOKEN_INVALID',
        'Link xem bản ghi không hợp lệ hoặc đã hết hạn',
      );
    }
    const rec = await this.dataSource
      .getRepository(MeetingRecordingEntity)
      .findOneBy({ id: recordingId });
    if (!rec || rec.status !== 'completed')
      throw new NotFoundException(RECORDING_NOT_FOUND);
    const file = await this.storage.stat(rec.storageKey);
    if (!file) throw new NotFoundException(RECORDING_NOT_FOUND);
    const meeting = await this.dataSource
      .getRepository(MeetingEntity)
      .findOneBy({ id: rec.meetingId });
    return {
      size: file.size,
      title: meeting?.title ?? 'meeting',
      startedAt: rec.startedAt ?? rec.requestedAt,
      open: (range?: { start: number; end: number }) =>
        this.storage.openRead(rec.storageKey, range),
    };
  }

  async remove(user: MeetingUser, meetingId: string, recordingId: string) {
    this.assertAccount(user);
    const rec = await this.dataSource
      .getRepository(MeetingRecordingEntity)
      .findOneBy({
        id: recordingId,
        meetingId,
      });
    if (!rec || !(isSystemAdmin(user) || rec.ownerId === user.userId)) {
      throw new NotFoundException(RECORDING_NOT_FOUND);
    }
    if (rec.status === 'deleted') return { id: rec.id, status: rec.status };
    if (isLive(rec.status)) {
      throw recordingError(
        409,
        'RECORDING_IN_PROGRESS',
        'Hãy dừng ghi hình trước khi xoá',
      );
    }
    // Xoá file trước: lỗi xoá file thì bản ghi vẫn còn để thử lại.
    await this.storage.delete(rec.storageKey);
    await this.dataSource.transaction(async (m) => {
      await m
        .getRepository(MeetingRecordingEntity)
        .update(
          { id: rec.id, status: In(['completed', 'failed']) },
          { status: 'deleted', deletedAt: new Date(), deletedBy: user.userId },
        );
      await this.log(m, rec.id, 'delete', user.userId);
    });
    return { id: rec.id, status: 'deleted' as const };
  }

  // ---- quyền ----

  /** Hạng tài khoản của chủ trì có được ghi hình không. */
  async hostAllowed(
    m: EntityManager,
    meeting: MeetingEntity,
    config: RecordingConfig,
  ) {
    const host = await m
      .getRepository(UserEntity)
      .findOneBy({ id: meeting.hostId });
    return !!host && config.allowedRoles.includes(host.role);
  }

  async assertMeetingAdmin(
    m: EntityManager,
    meetingId: string,
    userId: string,
  ) {
    const actor = await m
      .getRepository(MeetingMemberEntity)
      .findOneBy({ meetingId, userId });
    if (!isAdminRole(actor?.role)) {
      throw recordingError(
        403,
        'NOT_MEETING_ADMIN',
        'Chỉ chủ trì hoặc đồng chủ trì được thực hiện thao tác này',
      );
    }
  }

  async assertCanStart(
    m: EntityManager,
    meeting: MeetingEntity,
    input: BeginInput,
    config: RecordingConfig,
  ) {
    if (input.adminCheck)
      await this.assertMeetingAdmin(m, meeting.id, input.actorId);
    if (!(await this.hostAllowed(m, meeting, config))) {
      throw recordingError(
        403,
        'RECORDING_PLAN_NOT_ALLOWED',
        'Hạng tài khoản của chủ trì chưa được dùng tính năng ghi hình',
      );
    }
  }

  async lockOpenMeeting(m: EntityManager, id: string) {
    const meeting = await m.getRepository(MeetingEntity).findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!meeting) throw new NotFoundException(NOT_FOUND);
    if (!meetingOpen(meeting)) throw new NotFoundException(ENDED);
    return meeting;
  }

  private assertAccount(user: MeetingUser) {
    if (isGuest(user))
      throw new ForbiddenException('Khách không xem lại được bản ghi');
  }

  /** Chủ sở hữu bản ghi, chủ trì hiện tại của cuộc họp, hoặc system admin. rec null: quyền theo cuộc họp. */
  private canView(
    user: MeetingUser,
    rec: MeetingRecordingEntity | null,
    meeting: MeetingEntity,
  ) {
    if (isGuest(user)) return false;
    return (
      isSystemAdmin(user) ||
      meeting.hostId === user.userId ||
      rec?.ownerId === user.userId
    );
  }

  private async viewable(
    user: MeetingUser,
    meetingId: string,
    recordingId: string,
  ) {
    this.assertAccount(user);
    const rec = await this.dataSource
      .getRepository(MeetingRecordingEntity)
      .findOneBy({ id: recordingId, meetingId, status: Not('deleted') });
    const meeting = rec
      ? await this.dataSource
          .getRepository(MeetingEntity)
          .findOneBy({ id: meetingId })
      : null;
    if (!rec || !meeting || !this.canView(user, rec, meeting)) {
      throw new NotFoundException(RECORDING_NOT_FOUND);
    }
    return { rec, meeting };
  }

  private view(
    user: MeetingUser,
    rec: MeetingRecordingEntity,
    title: string | null,
  ) {
    return toRecordingView(
      rec,
      title,
      isSystemAdmin(user) || rec.ownerId === user.userId,
    );
  }

  private async meetingTitles(ids: string[]) {
    if (!ids.length) return new Map<string, string>();
    const meetings = await this.dataSource.getRepository(MeetingEntity).find({
      select: { id: true, title: true },
      where: { id: In([...new Set(ids)]) },
    });
    return new Map(meetings.map((meeting) => [meeting.id, meeting.title]));
  }

  async log(
    m: EntityManager,
    recordingId: string | null,
    type: string,
    actorId: string | null,
    detail: RecordingEventDetail | null = null,
  ) {
    await m.getRepository(MeetingRecordingEventEntity).insert({
      id: randomUUID(),
      recordingId,
      type,
      actorId,
      egressStatus: null,
      detail,
    });
  }

  /** Tên phòng của cuộc họp (dùng ở reconciliation). */
  roomOf(meetingId: string) {
    return meetingRoomName(meetingId);
  }
}
