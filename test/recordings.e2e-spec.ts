import { Test, type TestingModule } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AccessToken, EgressStatus, WebhookEvent } from 'livekit-server-sdk';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from './../src/app.module';
import { configureHttpApplication } from './../src/http-app';
import { MeetingRecordingEntity } from './../src/database/entities/meeting-recording.entity';
import { LiveKitEgressService } from './../src/livekit/livekit-egress.service';
import { LiveKitService } from './../src/livekit/livekit.service';
import { UsersService } from './../src/users/users.service';
import { createFakeEgress } from './support/fake-egress';
import { createFakeLiveKit } from './support/fake-livekit';
import { createTestDataSource } from './support/pg-mem';

const WEBHOOK_KEY = 'e2e-webhook-key';
const WEBHOOK_SECRET = 'e2e-webhook-secret-that-is-long-enough';

async function signWebhook(body: string) {
  const token = new AccessToken(WEBHOOK_KEY, WEBHOOK_SECRET);
  token.sha256 = createHash('sha256').update(body).digest('base64');
  return token.toJwt();
}

/** Constructor WebhookEvent của SDK đặt event = '', nên gán tên sự kiện sau. */
const hook = (
  event: string,
  init: ConstructorParameters<typeof WebhookEvent>[0],
) => Object.assign(new WebhookEvent(init), { event });

describe('Ghi hình (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let lk: ReturnType<typeof createFakeLiveKit>;
  let eg: ReturnType<typeof createFakeEgress>;
  let root: string;
  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    process.env.LIVEKIT_API_KEY = 'e2e-key';
    process.env.LIVEKIT_API_SECRET = 'e2e-secret-that-is-long-enough-for-hs256';
    process.env.LIVEKIT_PUBLIC_URL = 'wss://livekit.example';
    process.env.LIVEKIT_WEBHOOK_API_KEY = WEBHOOK_KEY;
    process.env.LIVEKIT_WEBHOOK_API_SECRET = WEBHOOK_SECRET;
    process.env.MEETING_JWT_SECRET = 'e2e-meeting-secret-that-is-long-enough';
    process.env.MEETING_EXPIRY_SWEEP_SECONDS = '0';
    process.env.RECORDING_ENABLED = 'true';
    process.env.RECORDING_RECONCILE_SECONDS = '0';
    process.env.RECORDING_MIN_FREE_GB = '0';
    root = await mkdtemp(join(tmpdir(), 'rec-e2e-'));
    process.env.RECORDING_LOCAL_ROOT = root;
    dataSource = await createTestDataSource();
    lk = createFakeLiveKit();
    eg = createFakeEgress();
    // Webhook xác minh chữ ký bằng code thật; phòng/token/egress dùng bản giả.
    const real = new LiveKitService();
    const livekit = Object.assign(lk.livekit, {
      receiveWebhook: (body: string, auth?: string) =>
        real.receiveWebhook(body, auth),
    });
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DataSource)
      .useValue(dataSource)
      .overrideProvider(LiveKitService)
      .useValue(livekit)
      .overrideProvider(LiveKitEgressService)
      .useValue(eg.egress)
      .compile();
    app = moduleFixture.createNestApplication<NestExpressApplication>({
      rawBody: true,
    });
    configureHttpApplication(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    if (dataSource.isInitialized) await dataSource.destroy();
    await rm(root, { recursive: true, force: true });
    delete process.env.RECORDING_ENABLED;
    delete process.env.RECORDING_LOCAL_ROOT;
  });

  async function login(username: string, role: 'pro' | 'basic' = 'pro') {
    await new UsersService(dataSource).create(null, {
      name: username,
      username,
      password: 'mat-khau-1',
      role,
    });
    const res = await http()
      .post('/auth/login')
      .send({ username, password: 'mat-khau-1' })
      .expect(200);
    return {
      Authorization:
        'Bearer ' + (res.body as { accessToken: string }).accessToken,
    };
  }

  async function webhook(event: WebhookEvent) {
    const body = event.toJsonString();
    await http()
      .post('/livekit/webhook')
      .set('Content-Type', 'application/webhook+json')
      .set('Authorization', await signWebhook(body))
      .send(body)
      .expect(200);
  }

  it('ghi → khách thấy trạng thái → dừng → webhook complete → xem (Range) → tải → xoá', async () => {
    const host = await login('host');
    const created = await http()
      .post('/meetings')
      .set(host)
      .send({ title: 'Họp', waitingRoom: false })
      .expect(201);
    const meetingId = (created.body as { meeting: { id: string } }).meeting.id;
    const room = 'meeting-' + meetingId;
    const guest = await http()
      .post('/meetings/' + meetingId + '/guest')
      .send({ name: 'Lan' })
      .expect(201);
    const guestAuth = {
      Authorization:
        'Bearer ' +
        (guest.body as { guest: { accessToken: string } }).guest.accessToken,
    };
    lk.present(
      room,
      (created.body as { meeting: { hostId: string } }).meeting.hostId,
    );

    // Khách thường không được ghi.
    const denied = await http()
      .post('/meetings/' + meetingId + '/recordings')
      .set(guestAuth)
      .send({})
      .expect(403);
    expect(denied.body).toMatchObject({ code: 'NOT_MEETING_ADMIN' });

    const start = await http()
      .post('/meetings/' + meetingId + '/recordings')
      .set(host)
      .send({})
      .expect(201);
    const recordingId = (start.body as { recording: { id: string } }).recording
      .id;
    await http()
      .post('/meetings/' + meetingId + '/recordings')
      .set(host)
      .send({})
      .expect(200);

    await webhook(
      hook('egress_started', {
        id: 'EV_1',
        egressInfo: eg.set('EG_1', EgressStatus.EGRESS_ACTIVE),
      }),
    );
    // Bot Egress vào phòng: không bị mời ra.
    await webhook(
      hook('participant_joined', {
        id: 'EV_2',
        room: { name: room },
        participant: { identity: 'EG_1', kind: 2 },
      }),
    );
    expect(lk.calls.removed).toEqual([]);

    const current = await http()
      .get('/meetings/' + meetingId + '/recordings/current')
      .set(guestAuth)
      .expect(200);
    expect(current.body).toMatchObject({
      enabled: true,
      canManage: false,
      recording: { id: recordingId, status: 'active' },
    });

    await http()
      .post('/meetings/' + meetingId + '/recordings/' + recordingId + '/stop')
      .set(host)
      .expect(200);
    const rec = await dataSource
      .getRepository(MeetingRecordingEntity)
      .findOneByOrFail({ id: recordingId });
    const path = join(root, rec.storageKey);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256)),
    );
    await webhook(
      hook('egress_ended', {
        id: 'EV_3',
        egressInfo: eg.set('EG_1', EgressStatus.EGRESS_COMPLETE),
      }),
    );

    const list = await http().get('/recordings').set(host).expect(200);
    expect(list.body).toMatchObject({
      items: [
        {
          id: recordingId,
          status: 'completed',
          sizeBytes: 1000,
          canPlay: true,
        },
      ],
    });
    await http().get('/recordings').set(guestAuth).expect(403);

    const playback = await http()
      .post(
        '/meetings/' +
          meetingId +
          '/recordings/' +
          recordingId +
          '/playback-url',
      )
      .set(host)
      .send({ purpose: 'playback' })
      .expect(200);
    const url = (playback.body as { url: string }).url;
    const full = await http().get(url).expect(200);
    expect(full.headers).toMatchObject({
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    const part = await http().get(url).set('Range', 'bytes=10-19').expect(206);
    expect(part.headers['content-range']).toBe('bytes 10-19/1000');
    expect([...(part.body as Buffer)]).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 10),
    );
    await http().get(url).set('Range', 'bytes=5000-').expect(416);
    await http()
      .get(
        '/recordings/' +
          recordingId +
          '/download' +
          url.slice(url.indexOf('?')),
      )
      .expect(401);
    await http()
      .get('/recordings/' + recordingId + '/stream?token=sai')
      .expect(401);
    await http()
      .get('/recordings/' + recordingId + '/stream')
      .expect(401);

    const download = await http()
      .post(
        '/meetings/' +
          meetingId +
          '/recordings/' +
          recordingId +
          '/playback-url',
      )
      .set(host)
      .send({ purpose: 'download' })
      .expect(200);
    const file = await http()
      .get((download.body as { url: string }).url)
      .expect(200);
    expect(file.headers['content-disposition']).toMatch(
      /^attachment; filename="meeting-\d{8}-\d{4}\.mp4"/,
    );

    await http()
      .delete('/meetings/' + meetingId + '/recordings/' + recordingId)
      .set(host)
      .expect(200);
    await http().get(url).expect(404);
  });

  it('lên lịch họp sáng mai kèm tự ghi hình; cờ tắt chặn ghi nhưng cuộc họp vẫn bình thường', async () => {
    const host = await login('host');
    const tomorrow = new Date(Date.now() + 24 * 3600_000);
    const scheduled = await http()
      .post('/meetings/schedule')
      .set(host)
      .send({ title: 'Họp sáng mai', scheduledAt: tomorrow.toISOString() })
      .expect(201);
    const meetingId = (scheduled.body as { id: string }).id;
    const schedule = await http()
      .post('/meetings/' + meetingId + '/recording-schedules')
      .set(host)
      .send({ durationMinutes: 90 })
      .expect(201);
    expect(schedule.body).toMatchObject({
      status: 'scheduled',
      durationMinutes: 90,
      startAt: tomorrow.toISOString(),
    });
    const listed = await http()
      .get('/meetings/' + meetingId + '/recording-schedules')
      .set(host)
      .expect(200);
    expect((listed.body as { items: unknown[] }).items).toHaveLength(1);
    const current = await http()
      .get('/meetings/' + meetingId + '/recordings/current')
      .set(host)
      .expect(200);
    expect(current.body).toMatchObject({
      recording: null,
      schedule: { id: (schedule.body as { id: string }).id },
    });

    process.env.RECORDING_ENABLED = 'false';
    const created = await http()
      .post('/meetings')
      .set(host)
      .send({ title: 'Họp ngay' })
      .expect(201);
    const id = (created.body as { meeting: { id: string } }).meeting.id;
    lk.present('meeting-' + id, 'x');
    const off = await http()
      .post('/meetings/' + id + '/recordings')
      .set(host)
      .send({})
      .expect(403);
    expect(off.body).toMatchObject({ code: 'RECORDING_DISABLED' });
    const health = await http().get('/health').expect(200);
    expect(health.body).toMatchObject({
      status: 'ok',
      config: { recording: { enabled: false } },
    });
  });
});
