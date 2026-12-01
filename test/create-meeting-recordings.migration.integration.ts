import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { QueryRunner } from 'typeorm';
import { CreateMeetings1764000000000 } from '../src/database/migrations/1764000000000-CreateMeetings';
import { AddMeetingControls1764100000000 } from '../src/database/migrations/1764100000000-AddMeetingControls';
import { AddUsersAndGuests1764200000000 } from '../src/database/migrations/1764200000000-AddUsersAndGuests';
import { AllowGuestCohost1764300000000 } from '../src/database/migrations/1764300000000-AllowGuestCohost';
import { AddMeetingSchedule1764400000000 } from '../src/database/migrations/1764400000000-AddMeetingSchedule';
import { AddUserRolesAndMeetingExpiry1764500000000 } from '../src/database/migrations/1764500000000-AddUserRolesAndMeetingExpiry';
import { CreateMeetingRecordings1764600000000 } from '../src/database/migrations/1764600000000-CreateMeetingRecordings';

const M = '11111111-1111-4111-8111-111111111111';
const U = '00000000-0000-4000-8000-000000000001';
const rid = (n: number) =>
  '22222222-2222-4222-8222-' + String(n).padStart(12, '0');

void describe('CreateMeetingRecordings migration', () => {
  let pg: PGlite;
  let runner: QueryRunner;
  const migration = new CreateMeetingRecordings1764600000000();
  const insert = (n: number, status: string, extra = '') =>
    pg.query(
      'INSERT INTO meeting_recordings (id, meeting_id, room_name, owner_id, status, layout, storage_kind, storage_key, started_by, requested_at' +
        (extra ? ', ' + extra.split('=')[0] : '') +
        ") VALUES ($1, $2, 'meeting-x', $3, $4, 'speaker', 'local', $5, $3, now()" +
        (extra ? ', ' + extra.split('=')[1] : '') +
        ')',
      [rid(n), M, U, status, 'meetings/' + M + '/' + rid(n) + '.mp4'],
    );

  beforeEach(async () => {
    pg = new PGlite();
    runner = {
      query: (sql: string) => pg.query(sql),
    } as unknown as QueryRunner;
    for (const m of [
      new CreateMeetings1764000000000(),
      new AddMeetingControls1764100000000(),
      new AddUsersAndGuests1764200000000(),
      new AllowGuestCohost1764300000000(),
      new AddMeetingSchedule1764400000000(),
      new AddUserRolesAndMeetingExpiry1764500000000(),
    ]) {
      await m.up(runner);
    }
    await pg.query(
      "INSERT INTO meetings (id, room_name, title, host_id, max_participants) VALUES ($1, $2, 'A', $3, 10)",
      [M, 'meeting-' + M, U],
    );
    await migration.up(runner);
  });

  afterEach(async () => {
    await pg.close();
  });

  void it('mỗi cuộc họp chỉ một bản ghi đang chạy; nhiều bản ghi đã xong vẫn được', async () => {
    await insert(1, 'active');
    await assert.rejects(insert(2, 'starting'), /uq_meeting_recordings_active/);
    await insert(3, 'completed');
    await insert(4, 'failed');
    await pg.query(
      "UPDATE meeting_recordings SET status = 'completed' WHERE id = $1",
      [rid(1)],
    );
    await insert(5, 'starting');
  });

  void it('ràng buộc trạng thái, egress_id duy nhất, deleted cần deleted_at, khoá ngoại RESTRICT', async () => {
    await assert.rejects(insert(1, 'paused'), /chk_meeting_recordings_status/);
    await insert(2, 'completed', "egress_id='EG_1'");
    await assert.rejects(
      insert(3, 'completed', "egress_id='EG_1'"),
      /uq_meeting_recordings_egress/,
    );
    await assert.rejects(
      pg.query(
        "UPDATE meeting_recordings SET status = 'deleted' WHERE id = $1",
        [rid(2)],
      ),
      /chk_meeting_recordings_deleted/,
    );
    await assert.rejects(
      pg.query('DELETE FROM meetings WHERE id = $1', [M]),
      /fk_meeting_recordings_meeting/,
    );
  });

  void it('một lịch tự ghi đang chờ mỗi cuộc họp; thời lượng hợp lệ', async () => {
    const schedule = (
      id: string,
      status: string,
      duration: number | null = null,
    ) =>
      pg.query(
        "INSERT INTO meeting_recording_schedules (id, meeting_id, start_at, duration_minutes, layout, status, created_by) VALUES ($1, $2, now(), $3, 'speaker', $4, $5)",
        [id, M, duration, status, U],
      );
    await schedule(rid(10), 'scheduled', 60);
    await assert.rejects(
      schedule(rid(11), 'scheduled'),
      /uq_meeting_recording_schedules_pending/,
    );
    await schedule(rid(12), 'cancelled');
    await assert.rejects(
      schedule(rid(13), 'started', 0),
      /chk_meeting_recording_schedules_duration/,
    );
  });

  void it('chạy lại không lỗi (idempotent); down xoá ba bảng, bảng cũ còn nguyên', async () => {
    await insert(1, 'completed');
    await migration.up(runner);
    const count = await pg.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM meeting_recordings',
    );
    assert.equal(count.rows[0].n, 1);
    await migration.down(runner);
    await assert.rejects(
      pg.query('SELECT 1 FROM meeting_recordings'),
      /meeting_recordings/,
    );
    await assert.rejects(
      pg.query('SELECT 1 FROM meeting_recording_schedules'),
      /meeting_recording_schedules/,
    );
    const meetings = await pg.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM meetings',
    );
    assert.equal(meetings.rows[0].n, 1);
  });
});
