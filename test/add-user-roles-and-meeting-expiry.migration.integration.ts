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

const M = '11111111-1111-4111-8111-111111111111';
const U1 = '00000000-0000-4000-8000-000000000001';
const U2 = '00000000-0000-4000-8000-000000000002';

void describe('AddUserRolesAndMeetingExpiry migration', () => {
  let pg: PGlite;
  let runner: QueryRunner;
  const migration = new AddUserRolesAndMeetingExpiry1764500000000();
  const roleOf = async (id: string) =>
    (
      await pg.query<{ role: string }>(`SELECT role FROM users WHERE id = $1`, [
        id,
      ])
    ).rows[0].role;

  beforeEach(async () => {
    pg = new PGlite();
    runner = {
      query: (sql: string) => pg.query(sql),
    } as unknown as QueryRunner;
    await new CreateMeetings1764000000000().up(runner);
    await new AddMeetingControls1764100000000().up(runner);
    await new AddUsersAndGuests1764200000000().up(runner);
    await new AllowGuestCohost1764300000000().up(runner);
    await new AddMeetingSchedule1764400000000().up(runner);
    await pg.query(
      `INSERT INTO users (id, name, username, password) VALUES ($1, 'Cũ', 'cu', 'x')`,
      [U1],
    );
    await pg.query(
      `INSERT INTO meetings (id, room_name, title, host_id, max_participants)
       VALUES ($1, $2, 'A', $3, 10)`,
      [M, `meeting-${M}`, U1],
    );
    await migration.up(runner);
  });

  afterEach(async () => {
    await pg.close();
  });

  void it('tài khoản cũ thành admin, tài khoản mới mặc định basic; hạng sai bị chặn', async () => {
    assert.equal(await roleOf(U1), 'admin');
    await pg.query(
      `INSERT INTO users (id, name, username, password) VALUES ($1, 'Mới', 'moi', 'x')`,
      [U2],
    );
    assert.equal(await roleOf(U2), 'basic');
    await assert.rejects(
      pg.query(`UPDATE users SET role = 'vip' WHERE id = $1`, [U2]),
      /chk_users_role/,
    );
  });

  void it('cuộc họp cũ không có hạn; chạy lại không đổi hạng đã đặt', async () => {
    const meeting = await pg.query<{ expires_at: Date | null }>(
      `SELECT expires_at FROM meetings WHERE id = $1`,
      [M],
    );
    assert.equal(meeting.rows[0].expires_at, null);
    await pg.query(`UPDATE users SET role = 'pro' WHERE id = $1`, [U1]);
    await migration.up(runner);
    assert.equal(await roleOf(U1), 'pro');
  });

  void it('down xoá cột role và expires_at', async () => {
    await migration.down(runner);
    await assert.rejects(pg.query(`SELECT role FROM users`), /role/);
    await assert.rejects(
      pg.query(`SELECT expires_at FROM meetings`),
      /expires_at/,
    );
  });
});
