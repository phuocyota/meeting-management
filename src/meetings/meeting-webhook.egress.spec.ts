import {
  EgressInfo,
  EgressStatus,
  type WebhookEvent,
} from 'livekit-server-sdk';
import type { DataSource } from 'typeorm';
import { createFakeLiveKit } from '../../test/support/fake-livekit';
import { createTestDataSource } from '../../test/support/pg-mem';
import type { MeetingUser } from '../auth/auth.types';
import { UserEntity } from '../database/entities/user.entity';
import type { RecordingWebhookService } from '../recordings/recording-webhook.service';
import { MeetingWebhookService } from './meeting-webhook.service';
import { MeetingsService } from './meetings.service';

const uid = (n: number) =>
  '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const host: MeetingUser = {
  userId: uid(1),
  name: 'A',
  kind: 'user',
  meetingId: null,
};

/** Hồi quy: bot ghi hình (Egress) và agent vào phòng meeting không được bị mời ra; egress_* chuyển cho ghi hình. */
describe('MeetingWebhookService với Egress', () => {
  let dataSource: DataSource;
  let lk: ReturnType<typeof createFakeLiveKit>;
  let recordings: { handles: jest.Mock; handle: jest.Mock };
  let webhooks: MeetingWebhookService;
  let room: string;

  beforeEach(async () => {
    dataSource = await createTestDataSource();
    lk = createFakeLiveKit();
    recordings = {
      handles: jest.fn((event: WebhookEvent) =>
        event.event.startsWith('egress_'),
      ),
      handle: jest.fn(() => Promise.resolve()),
    };
    webhooks = new MeetingWebhookService(
      dataSource,
      lk.livekit,
      recordings as unknown as RecordingWebhookService,
    );
    await dataSource.getRepository(UserEntity).save({
      id: uid(1),
      name: 'A',
      username: 'a',
      password: 'x',
      role: 'pro',
    });
    const { meeting } = await new MeetingsService(
      dataSource,
      lk.livekit,
    ).create(host, { title: 'A' });
    room = 'meeting-' + meeting.id;
  });

  afterEach(() => dataSource.destroy());

  const joined = (participant: Record<string, unknown>) =>
    ({
      event: 'participant_joined',
      room: { name: room },
      participant,
    }) as unknown as WebhookEvent;

  it('không mời bot Egress/agent/recorder ra', async () => {
    await webhooks.handle(joined({ identity: 'EG_abc', kind: 2 }));
    await webhooks.handle(joined({ identity: 'agent-1', kind: 4 }));
    await webhooks.handle(
      joined({ identity: 'rec', permission: { recorder: true } }),
    );
    expect(lk.calls.removed).toEqual([]);
    expect(lk.calls.updated).toEqual([]);
  });

  it('người lạ (kind STANDARD) vẫn bị mời ra như cũ', async () => {
    await webhooks.handle(joined({ identity: uid(9), kind: 0 }));
    await webhooks.handle(joined({ identity: uid(8) }));
    expect(lk.calls.removed).toEqual([
      { room, identity: uid(9) },
      { room, identity: uid(8) },
    ]);
  });

  it('egress_* chuyển cho ghi hình, participant_joined thì không', async () => {
    const event = {
      event: 'egress_ended',
      egressInfo: new EgressInfo({
        egressId: 'EG_1',
        roomName: room,
        status: EgressStatus.EGRESS_COMPLETE,
      }),
    } as unknown as WebhookEvent;
    await webhooks.handle(event);
    expect(recordings.handle).toHaveBeenCalledWith(event);
    await webhooks.handle(joined({ identity: uid(1) }));
    expect(recordings.handle).toHaveBeenCalledTimes(1);
  });
});
