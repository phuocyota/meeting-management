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
import { CreateLoginTickets1764700000000 } from '../src/database/migrations/1764700000000-CreateLoginTickets';

const M = '11111111-1111-4111-8111-111111111111';
const U = '00000000-0000-4000-8000-000000000001';
const T = (n: number) =>
  '33333333-3333-4333-8333-' + String(n).padStart(12, '0');

void describe('CreateLoginTickets migration', () => {
  let pg: PGlite;
  let runner: QueryRunner;
  const migration = new CreateLoginTickets1764700000000();
  const insert = (n: number, hash: string, user = U) =>
    pg.query(
      "INSERT INTO login_tickets (id, token_hash, user_id, meeting_id, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour')",
      [T(n), hash, user, M],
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
      "INSERT INTO users (id, name, username, password) VALUES ($1, 'A', 'a', 'x')",
      [U],
    );
    await pg.query(
      "INSERT INTO meetings (id, room_name, title, host_id, max_participants) VALUES ($1, $2, 'A', $3, 10)",
      [M, 'meeting-' + M, U],
    );
    await migration.up(runner);
  });

  afterEach(async () => {
    await pg.close();
  });

  void it('token_hash duy nhất; user phải tồn tại', async () => {
    await insert(1, 'h1');
    await assert.rejects(insert(2, 'h1'), /uq_login_tickets_token_hash/);
    await assert.rejects(
      insert(3, 'h3', '00000000-0000-4000-8000-000000000009'),
      /fk_login_tickets_user/,
    );
  });

  void it('xoá tài khoản thì xoá vé; chạy lại up không lỗi; down xoá bảng', async () => {
    await insert(1, 'h1');
    await migration.up(runner);
    await pg.query('DELETE FROM meetings WHERE id = $1', [M]);
    const left = await pg.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM login_tickets',
    );
    assert.equal(left.rows[0].n, 0);
    await migration.down(runner);
    await assert.rejects(
      pg.query('SELECT 1 FROM login_tickets'),
      /login_tickets/,
    );
  });
});
