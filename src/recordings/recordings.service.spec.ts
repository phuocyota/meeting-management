import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EgressStatus } from 'livekit-server-sdk';
import type { DataSource } from 'typeorm';
import { createFakeEgress } from '../../test/support/fake-egress';
import { createFakeLiveKit } from '../../test/support/fake-livekit';
import { createTestDataSource } from '../../test/support/pg-mem';
import type { MeetingUser } from '../auth/auth.types';
import { MeetingRecordingEventEntity } from '../database/entities/meeting-recording-event.entity';
import { MeetingRecordingScheduleEntity } from '../database/entities/meeting-recording-schedule.entity';
import { MeetingRecordingEntity } from '../database/entities/meeting-recording.entity';
import { UserEntity, type UserRole } from '../database/entities/user.entity';
import { MeetingsService } from '../meetings/meetings.service';
import { RecordingNotifier } from './recording-notifier';
import { RecordingReconcileService } from './recording-reconcile.service';
import { RecordingSchedulesService } from './recording-schedules.service';
import { RecordingsService } from './recordings.service';
import { LocalRecordingStorage } from './storage/local-recording-storage';

const uid = (n: number) =>
  '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const account = (n: number, role?: UserRole): MeetingUser => ({
  userId: uid(n),
  name: 'User ' + n,
  kind: 'user',
  meetingId: null,
  role,
});
const HOST = account(1);
const COHOST = account(2);
const MEMBER = account(3);
const BASIC = account(4);
const ADMIN = account(9, 'admin');
const HOUR = 3600_000;

/** Bắt lỗi và trả { status, code } để so sánh. */
async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    const e = error as {
      getStatus?: () => number;
      getResponse?: () => unknown;
    };
    const body = (e.getResponse?.() ?? {}) as { code?: string };
    return { status: e.getStatus?.(), code: body.code };
  }
  throw new Error('Không có lỗi');
}

describe('RecordingsService', () => {
  let dataSource: DataSource;
  let lk: ReturnType<typeof createFakeLiveKit>;
  let eg: ReturnType<typeof createFakeEgress>;
  let root: string;
  let meetings: MeetingsService;
  let recordings: RecordingsService;
  let schedules: RecordingSchedulesService;
  let reconcile: RecordingReconcileService;
  let meetingId: string;
  let room: string;

  const repo = () => dataSource.getRepository(MeetingRecordingEntity);
  const writeVideo = async (recordingId: string, bytes = 1000) => {
    const rec = await repo().findOneByOrFail({ id: recordingId });
    const path = join(root, rec.storageKey);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.alloc(bytes, 1));
  };
  const egressOf = async (recordingId: string) =>
    (await repo().findOneByOrFail({ id: recordingId })).egressId!;
  const recordingTopics = () =>
    lk.calls.data.filter((d) => d.topic === 'meeting.recording');

  beforeEach(async () => {
    process.env.MEETING_JWT_SECRET =
      'recording-test-secret-that-is-long-enough';
    process.env.RECORDING_ENABLED = 'true';
    process.env.RECORDING_MIN_FREE_GB = '0';
    process.env.RECORDING_STOP_FREE_GB = '0';
    delete process.env.RECORDING_USER_QUOTA_GB;
    delete process.env.RECORDING_MAX_CONCURRENT;
    root = await mkdtemp(join(tmpdir(), 'recordings-'));
    dataSource = await createTestDataSource();
    lk = createFakeLiveKit();
    eg = createFakeEgress();
    const storage = new LocalRecordingStorage('local', '/out', root);
    const notifier = new RecordingNotifier(lk.livekit);
    recordings = new RecordingsService(
      dataSource,
      lk.livekit,
      eg.egress,
      notifier,
      storage,
    );
    schedules = new RecordingSchedulesService(dataSource, recordings, notifier);
    reconcile = new RecordingReconcileService(
      dataSource,
      recordings,
      schedules,
      eg.egress,
      storage,
    );
    meetings = new MeetingsService(dataSource, lk.livekit);
    await dataSource.getRepository(UserEntity).save(
      [1, 2, 3, 4, 9].map((n) => ({
        id: uid(n),
        name: 'User ' + n,
        username: 'user' + n,
        password: 'x',
        role: n === 4 ? 'basic' : n === 9 ? 'admin' : 'pro',
      })),
    );
    ({
      meeting: { id: meetingId },
    } = await meetings.create(HOST, {
      title: 'Họp tuần',
      coHostIds: [COHOST.userId],
      waitingRoom: false,
    }));
    room = 'meeting-' + meetingId;
    await meetings.join(MEMBER, meetingId);
    lk.present(room, HOST.userId);
  });

  afterEach(async () => {
    await dataSource.destroy();
    await rm(root, { recursive: true, force: true });
    delete process.env.RECORDING_ENABLED;
  });

  describe('bắt đầu', () => {
    it('chủ trì bắt đầu: tạo bản ghi starting, gọi Room Composite MP4 layout speaker, báo cả phòng', async () => {
      const { recording, created } = await recordings.start(HOST, meetingId);
      expect(created).toBe(true);
      expect(recording).toMatchObject({
        meetingId,
        status: 'starting',
        startedBy: { userId: HOST.userId },
      });
      expect(eg.calls.started).toEqual([
        {
          room,
          filepath: '/out/meetings/' + meetingId + '/' + recording.id + '.mp4',
          layout: 'speaker',
        },
      ]);
      const saved = await repo().findOneByOrFail({ id: recording.id });
      expect(saved).toMatchObject({
        egressId: 'EG_1',
        ownerId: HOST.userId,
        storageKind: 'local',
      });
      expect(recordingTopics()[0]).toMatchObject({
        room,
        to: undefined,
        payload: {
          type: 'recording_changed',
          meetingId,
          recording: { id: recording.id, status: 'starting' },
        },
      });
    });

    it('bấm lại khi đang ghi: trả bản ghi cũ, không tạo egress thứ hai', async () => {
      const first = await recordings.start(HOST, meetingId);
      const second = await recordings.start(COHOST, meetingId);
      expect(second).toMatchObject({
        created: false,
        recording: { id: first.recording.id },
      });
      expect(eg.calls.started).toHaveLength(1);
    });

    it('đồng chủ trì được ghi; người tham gia thường thì không', async () => {
      expect(await failure(recordings.start(MEMBER, meetingId))).toEqual({
        status: 403,
        code: 'NOT_MEETING_ADMIN',
      });
      await expect(recordings.start(COHOST, meetingId)).resolves.toMatchObject({
        created: true,
      });
    });

    it('chủ trì hạng basic không được ghi', async () => {
      const { meeting } = await meetings.create(BASIC, {
        title: 'Basic',
        waitingRoom: false,
      });
      lk.present('meeting-' + meeting.id, BASIC.userId);
      expect(await failure(recordings.start(BASIC, meeting.id))).toEqual({
        status: 403,
        code: 'RECORDING_PLAN_NOT_ALLOWED',
      });
    });

    it('cờ tắt chặn bắt đầu nhưng vẫn dừng được', async () => {
      const { recording } = await recordings.start(HOST, meetingId);
      process.env.RECORDING_ENABLED = 'false';
      expect(await failure(recordings.start(HOST, meetingId))).toEqual({
        status: 403,
        code: 'RECORDING_DISABLED',
      });
      await expect(
        recordings.stop(HOST, meetingId, recording.id),
      ).resolves.toMatchObject({
        recording: { status: 'stopping' },
      });
      expect((await recordings.current(MEMBER, meetingId)).enabled).toBe(false);
    });

    it('phòng chưa có ai, đĩa đầy: không tạo bản ghi', async () => {
      const { meeting } = await meetings.create(HOST, {
        title: 'Trống',
        waitingRoom: false,
      });
      expect(await failure(recordings.start(HOST, meeting.id))).toEqual({
        status: 409,
        code: 'ROOM_NOT_STARTED',
      });
      process.env.RECORDING_MIN_FREE_GB = '100000000';
      expect(await failure(recordings.start(HOST, meetingId))).toEqual({
        status: 507,
        code: 'RECORDING_DISK_FULL',
      });
      expect(await repo().count()).toBe(0);
      expect(eg.calls.started).toHaveLength(0);
    });

    it('giới hạn một bản ghi đồng thời toàn hệ thống; quota của chủ sở hữu', async () => {
      await recordings.start(HOST, meetingId);
      const { meeting } = await meetings.create(COHOST, {
        title: 'B',
        waitingRoom: false,
      });
      lk.present('meeting-' + meeting.id, COHOST.userId);
      expect(await failure(recordings.start(COHOST, meeting.id))).toEqual({
        status: 409,
        code: 'RECORDING_CONCURRENCY_LIMIT',
      });
      process.env.RECORDING_MAX_CONCURRENT = '5';
      process.env.RECORDING_USER_QUOTA_GB = '0.000001';
      await repo().update(
        { meetingId },
        {
          status: 'completed',
          sizeBytes: '5000',
          ownerId: COHOST.userId,
          endedAt: new Date(),
        },
      );
      expect(await failure(recordings.start(COHOST, meeting.id))).toEqual({
        status: 409,
        code: 'RECORDING_QUOTA_EXCEEDED',
      });
    });

    it('Egress lỗi: 503, bản ghi failed, giải phóng slot để ghi lại', async () => {
      eg.failNextStart();
      expect(await failure(recordings.start(HOST, meetingId))).toEqual({
        status: 503,
        code: 'EGRESS_UNAVAILABLE',
      });
      expect(await repo().findOneByOrFail({ meetingId })).toMatchObject({
        status: 'failed',
        errorCode: 'EGRESS_START_FAILED',
      });
      await expect(recordings.start(HOST, meetingId)).resolves.toMatchObject({
        created: true,
      });
    });
  });

  describe('webhook / trạng thái egress', () => {
    it('active → dừng → complete có file: completed, có dung lượng; sự kiện trùng và cũ bị bỏ qua', async () => {
      const { recording } = await recordings.start(HOST, meetingId);
      const egressId = await egressOf(recording.id);
      const active = eg.set(egressId, EgressStatus.EGRESS_ACTIVE);
      await recordings.applyEgressInfo(active, {
        type: 'egress_updated',
        eventId: 'EV_1',
      });
      expect(
        (await recordings.current(MEMBER, meetingId)).recording,
      ).toMatchObject({ status: 'active' });

      await recordings.stop(HOST, meetingId, recording.id);
      expect(eg.calls.stopped).toEqual([egressId]);
      expect(await repo().findOneByOrFail({ id: recording.id })).toMatchObject({
        status: 'stopping',
        stoppedBy: HOST.userId,
        stoppedReason: 'user',
      });

      await writeVideo(recording.id, 4321);
      const done = eg.set(egressId, EgressStatus.EGRESS_COMPLETE);
      await recordings.applyEgressInfo(done, {
        type: 'egress_ended',
        eventId: 'EV_2',
      });
      await recordings.applyEgressInfo(done, {
        type: 'egress_ended',
        eventId: 'EV_2',
      });
      // Sự kiện ACTIVE cũ đến muộn.
      await recordings.applyEgressInfo(active, {
        type: 'egress_updated',
        eventId: 'EV_3',
      });
      const completed = await repo().findOneByOrFail({ id: recording.id });
      expect(completed).toMatchObject({
        status: 'completed',
        egressStatus: 'EGRESS_COMPLETE',
      });
      expect(Number(completed.sizeBytes)).toBe(4321);
      expect(
        await dataSource
          .getRepository(MeetingRecordingEventEntity)
          .countBy({ id: 'EV_2' }),
      ).toBe(1);
      expect(
        recordingTopics().map(
          (d) =>
            (d.payload as { recording: { status: string } }).recording.status,
        ),
      ).toEqual(['starting', 'active', 'stopping', 'completed']);
      expect(
        (await recordings.current(MEMBER, meetingId)).recording,
      ).toBeNull();
    });

    it('complete mà không có file: failed', async () => {
      const { recording } = await recordings.start(HOST, meetingId);
      await recordings.applyEgressInfo(
        eg.set(await egressOf(recording.id), EgressStatus.EGRESS_COMPLETE),
        {
          type: 'egress_ended',
        },
      );
      expect(await repo().findOneByOrFail({ id: recording.id })).toMatchObject({
        status: 'failed',
        errorCode: 'RECORDING_FILE_MISSING',
      });
    });

    it('webhook tới trước khi lưu egress_id: khớp theo đường dẫn file; egress phòng CRM bị bỏ qua', async () => {
      const { recording } = await recordings.start(HOST, meetingId);
      await repo().update({ id: recording.id }, { egressId: null });
      const info = eg.set('EG_1', EgressStatus.EGRESS_ACTIVE);
      await recordings.applyEgressInfo(info, { type: 'egress_started' });
      expect(await repo().findOneByOrFail({ id: recording.id })).toMatchObject({
        egressId: 'EG_1',
        status: 'active',
      });

      info.roomName = 'schedule-42';
      info.egressId = 'EG_CRM';
      expect(
        await recordings.applyEgressInfo(info, {
          type: 'egress_started',
          eventId: 'EV_CRM',
        }),
      ).toBeNull();
      expect(
        await dataSource
          .getRepository(MeetingRecordingEventEntity)
          .countBy({ id: 'EV_CRM' }),
      ).toBe(0);
    });

    it('dừng lặp lại an toàn; bản ghi của cuộc họp khác → 404', async () => {
      const { recording } = await recordings.start(HOST, meetingId);
      await recordings.stop(HOST, meetingId, recording.id);
      await recordings.stop(COHOST, meetingId, recording.id);
      expect(eg.calls.stopped).toHaveLength(1);
      const { meeting } = await meetings.create(HOST, {
        title: 'Khác',
        waitingRoom: false,
      });
      expect(
        (await failure(recordings.stop(HOST, meeting.id, recording.id))).status,
      ).toBe(404);
      expect(
        await failure(recordings.stop(MEMBER, meetingId, recording.id)),
      ).toEqual({
        status: 403,
        code: 'NOT_MEETING_ADMIN',
      });
    });
  });

  describe('xem lại', () => {
    const complete = async () => {
      const { recording } = await recordings.start(HOST, meetingId);
      await writeVideo(recording.id);
      await recordings.applyEgressInfo(
        eg.set(await egressOf(recording.id), EgressStatus.EGRESS_COMPLETE),
        {
          type: 'egress_ended',
        },
      );
      return recording.id;
    };

    it('trạng thái hiện tại cho mọi thành viên; chỉ admin có canManage', async () => {
      await recordings.start(HOST, meetingId);
      expect(await recordings.current(MEMBER, meetingId)).toMatchObject({
        enabled: true,
        canManage: false,
        recording: { status: 'starting' },
      });
      expect((await recordings.current(COHOST, meetingId)).canManage).toBe(
        true,
      );
    });

    it('chủ sở hữu và system admin xem/lấy link; người khác 404, khách 403', async () => {
      const id = await complete();
      expect((await recordings.listForMeeting(HOST, meetingId)).items).toEqual([
        expect.objectContaining({
          id,
          status: 'completed',
          canPlay: true,
          canDelete: true,
          sizeBytes: 1000,
        }),
      ]);
      expect((await recordings.listMine(ADMIN, {})).items).toHaveLength(1);
      expect((await recordings.listMine(MEMBER, {})).items).toHaveLength(0);
      expect(
        (await failure(recordings.detail(MEMBER, meetingId, id))).status,
      ).toBe(404);
      expect(
        (await failure(recordings.listForMeeting(MEMBER, meetingId))).status,
      ).toBe(404);
      const guest: MeetingUser = {
        userId: uid(50),
        name: 'Khách',
        kind: 'guest',
        meetingId,
      };
      expect(
        (await failure(recordings.detail(guest, meetingId, id))).status,
      ).toBe(403);

      const { url } = await recordings.playbackUrl(
        HOST,
        meetingId,
        id,
        'playback',
      );
      expect(url).toMatch(
        new RegExp('^/recordings/' + id + '/stream\\?token='),
      );
      const token = decodeURIComponent(url.split('token=')[1]);
      const file = await recordings.openForPlayback(id, token, 'playback');
      expect(file.size).toBe(1000);
      expect(
        await failure(recordings.openForPlayback(id, token, 'download')),
      ).toEqual({
        status: 401,
        code: 'PLAYBACK_TOKEN_INVALID',
      });
      await expect(
        recordings.playbackUrl(ADMIN, meetingId, id, 'download'),
      ).resolves.toBeDefined();
    });

    it('chưa xong thì chưa xem được; file mất thì báo lỗi và chuyển failed', async () => {
      const { recording } = await recordings.start(HOST, meetingId);
      expect(
        await failure(
          recordings.playbackUrl(HOST, meetingId, recording.id, 'playback'),
        ),
      ).toEqual({
        status: 409,
        code: 'RECORDING_NOT_READY',
      });
      await repo().update(
        { id: recording.id },
        { status: 'completed', endedAt: new Date() },
      );
      expect(
        await failure(
          recordings.playbackUrl(HOST, meetingId, recording.id, 'playback'),
        ),
      ).toEqual({
        status: 404,
        code: 'RECORDING_FILE_MISSING',
      });
      expect((await repo().findOneByOrFail({ id: recording.id })).status).toBe(
        'failed',
      );
    });

    it('xoá: không xoá khi đang ghi; xoá file và đánh dấu deleted; gọi lại vẫn ổn', async () => {
      const { recording } = await recordings.start(HOST, meetingId);
      expect(
        await failure(recordings.remove(HOST, meetingId, recording.id)),
      ).toEqual({
        status: 409,
        code: 'RECORDING_IN_PROGRESS',
      });
      await repo().delete({ id: recording.id });
      const id = await complete();
      const key = (await repo().findOneByOrFail({ id })).storageKey;
      expect(
        (await failure(recordings.remove(COHOST, meetingId, id))).status,
      ).toBe(404);
      await expect(recordings.remove(HOST, meetingId, id)).resolves.toEqual({
        id,
        status: 'deleted',
      });
      await expect(recordings.remove(HOST, meetingId, id)).resolves.toEqual({
        id,
        status: 'deleted',
      });
      const storage = new LocalRecordingStorage('local', '/out', root);
      expect(await storage.stat(key)).toBeNull();
      expect((await recordings.listForMeeting(HOST, meetingId)).items).toEqual(
        [],
      );
    });
  });

  describe('lịch tự ghi hình', () => {
    let scheduledId: string;
    let startAt: Date;

    beforeEach(async () => {
      startAt = new Date(Date.now() + 24 * HOUR);
      ({ id: scheduledId } = await meetings.schedule(HOST, {
        title: 'Họp sáng mai',
        scheduledAt: startAt,
        coHostIds: [COHOST.userId],
      }));
    });

    it('mặc định ghi lúc cuộc họp bắt đầu; mỗi cuộc họp một lịch đang chờ; huỷ được', async () => {
      const schedule = await schedules.create(HOST, scheduledId, {
        durationMinutes: 60,
      });
      expect(schedule).toMatchObject({
        startAt,
        durationMinutes: 60,
        status: 'scheduled',
        layout: 'speaker',
      });
      expect(await failure(schedules.create(COHOST, scheduledId, {}))).toEqual({
        status: 409,
        code: 'RECORDING_SCHEDULE_EXISTS',
      });
      const pending = lk.calls.data.filter(
        (d) =>
          (d.payload as { type: string }).type === 'recording_schedule_changed',
      );
      expect(pending[0]).toMatchObject({
        room: 'meeting-' + scheduledId,
        payload: { schedule: { id: schedule.id } },
      });
      await expect(
        schedules.cancel(COHOST, scheduledId, schedule.id),
      ).resolves.toMatchObject({ status: 'cancelled' });
      await expect(
        schedules.create(HOST, scheduledId, {}),
      ).resolves.toMatchObject({ status: 'scheduled' });
    });

    it('kiểm tra quyền và giờ hẹn', async () => {
      expect(
        (await failure(schedules.create(MEMBER, scheduledId, {}))).code,
      ).toBe('NOT_MEETING_ADMIN');
      expect(
        (
          await failure(
            schedules.create(HOST, scheduledId, {
              startAt: new Date(Date.now() - 1000),
            }),
          )
        ).status,
      ).toBe(400);
      expect(
        (await failure(schedules.create(HOST, meetingId, {}))).status,
      ).toBe(400);
    });

    it('tới giờ: phòng trống thì chờ, có người thì tự ghi và tự dừng khi hết thời lượng', async () => {
      const schedule = await schedules.create(HOST, scheduledId, {
        durationMinutes: 30,
      });
      expect(await schedules.triggerDue(new Date(+startAt - 1000))).toBe(0);

      expect(await schedules.triggerDue(new Date(+startAt + 1000))).toBe(0);
      expect(
        await dataSource
          .getRepository(MeetingRecordingScheduleEntity)
          .findOneByOrFail({ id: schedule.id }),
      ).toMatchObject({
        status: 'scheduled',
        attempts: 1,
        lastError: 'ROOM_NOT_STARTED',
      });

      lk.present('meeting-' + scheduledId, HOST.userId);
      expect(await schedules.triggerDue(new Date(+startAt + 60_000))).toBe(1);
      const started = await dataSource
        .getRepository(MeetingRecordingScheduleEntity)
        .findOneByOrFail({ id: schedule.id });
      expect(started.status).toBe('started');
      const recording = await repo().findOneByOrFail({
        id: started.recordingId!,
      });
      expect(recording).toMatchObject({
        startedBy: HOST.userId,
        stopAt: new Date(+startAt + 30 * 60_000),
      });

      await recordings.applyEgressInfo(
        eg.set(recording.egressId!, EgressStatus.EGRESS_ACTIVE),
        { type: 'egress_updated' },
      );
      await reconcile.sweep(new Date(+startAt + 31 * 60_000));
      expect(await repo().findOneByOrFail({ id: recording.id })).toMatchObject({
        status: 'stopping',
        stoppedReason: 'scheduled_end',
      });
    });

    it('quá thời gian chờ mà phòng vẫn trống: bỏ qua', async () => {
      const schedule = await schedules.create(HOST, scheduledId, {});
      expect(await schedules.triggerDue(new Date(+startAt + 2 * HOUR))).toBe(1);
      expect(
        await dataSource
          .getRepository(MeetingRecordingScheduleEntity)
          .findOneByOrFail({ id: schedule.id }),
      ).toMatchObject({
        status: 'skipped',
        lastError: 'ROOM_NOT_STARTED',
      });
    });
  });

  describe('reconciliation', () => {
    it('egress mất dấu, khởi động dở quá hạn → failed', async () => {
      const { recording } = await recordings.start(HOST, meetingId);
      eg.egresses.clear();
      await reconcile.sweep();
      expect(await repo().findOneByOrFail({ id: recording.id })).toMatchObject({
        status: 'failed',
        errorCode: 'EGRESS_LOST',
      });

      const second = await recordings.start(HOST, meetingId);
      eg.egresses.clear();
      await repo().update({ id: second.recording.id }, { egressId: null });
      await reconcile.sweep(new Date(Date.now() + 10 * 60_000));
      expect(
        await repo().findOneByOrFail({ id: second.recording.id }),
      ).toMatchObject({
        status: 'failed',
        errorCode: 'EGRESS_START_TIMEOUT',
      });
    });

    it('egress đã xong khi BE khởi động lại: chốt completed; quá thời lượng/cuộc họp kết thúc thì dừng', async () => {
      const { recording } = await recordings.start(HOST, meetingId);
      await writeVideo(recording.id);
      eg.set('EG_1', EgressStatus.EGRESS_COMPLETE);
      await reconcile.sweep();
      expect((await repo().findOneByOrFail({ id: recording.id })).status).toBe(
        'completed',
      );

      const second = await recordings.start(HOST, meetingId);
      eg.set('EG_2', EgressStatus.EGRESS_ACTIVE);
      await reconcile.sweep(new Date(Date.now() + 3 * HOUR));
      expect(
        await repo().findOneByOrFail({ id: second.recording.id }),
      ).toMatchObject({
        status: 'stopping',
        stoppedReason: 'max_duration',
      });

      eg.set('EG_2', EgressStatus.EGRESS_COMPLETE);
      await reconcile.sweep();
      const third = await recordings.start(HOST, meetingId);
      eg.set('EG_3', EgressStatus.EGRESS_ACTIVE);
      await meetings.end(HOST, meetingId);
      await reconcile.sweep();
      expect(
        await repo().findOneByOrFail({ id: third.recording.id }),
      ).toMatchObject({
        status: 'stopping',
        stoppedReason: 'meeting_ended',
      });
    });

    it('egress đang chạy ở phòng meeting mà DB không biết: dừng', async () => {
      await recordings.start(HOST, meetingId);
      await dataSource.query('DELETE FROM "meeting_recording_events"');
      await dataSource.query('DELETE FROM "meeting_recordings"');
      await reconcile.sweep();
      expect(eg.calls.stopped).toEqual(['EG_1']);
    });
  });
});
