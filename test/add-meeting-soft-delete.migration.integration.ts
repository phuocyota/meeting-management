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
import { AddMeetingSoftDelete1764800000000 } from '../src/database/migrations/1764800000000-AddMeetingSoftDelete';

const M = '11111111-1111-4111-8111-111111111111';
const U = '00000000-0000-4000-8000-000000000001';

void describe('AddMeetingSoftDelete migration', () => {
  let pg: PGlite;
  let runner: QueryRunner;
  const migration = new AddMeetingSoftDelete1764800000000();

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

  void it('cuộc họp cũ chưa xoá; chỉ xoá được cuộc họp đã kết thúc', async () => {
    const before = await pg.query<{ deleted_at: Date | null }>(
      'SELECT deleted_at FROM meetings WHERE id = $1',
      [M],
    );
    assert.equal(before.rows[0].deleted_at, null);
    await assert.rejects(
      pg.query(
        'UPDATE meetings SET deleted_at = now(), deleted_by = $2 WHERE id = $1',
        [M, U],
      ),
      /chk_meetings_deleted/,
    );
    await pg.query(
      "UPDATE meetings SET status = 'ended', ended_at = now(), deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [M, U],
    );
  });

  void it('chạy lại up không lỗi; down bỏ cột', async () => {
    await migration.up(runner);
    await migration.down(runner);
    await assert.rejects(
      pg.query('SELECT deleted_at FROM meetings'),
      /deleted_at/,
    );
  });
});
