import { UnauthorizedException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { createFakeLiveKit } from '../../test/support/fake-livekit';
import { createTestDataSource } from '../../test/support/pg-mem';
import { LoginTicketEntity } from '../database/entities/login-ticket.entity';
import { MeetingEntity } from '../database/entities/meeting.entity';
import { MeetingsService } from '../meetings/meetings.service';
import {
  LoginTicketsService,
  loginTicketTtlMinutes,
} from './login-tickets.service';
import { UsersService } from './users.service';

describe('LoginTicketsService', () => {
  let dataSource: DataSource;
  let tickets: LoginTicketsService;
  let userId: string;
  let meetingId: string;
  const fe = process.env.MEETING_FE_URL;
  const ttl = process.env.LOGIN_TICKET_TTL_MINUTES;

  beforeEach(async () => {
    process.env.MEETING_JWT_SECRET ??=
      'login-ticket-test-secret-long-enough-32';
    dataSource = await createTestDataSource();
    tickets = new LoginTicketsService(dataSource);
    const user = await new UsersService(dataSource).create(null, {
      username: 'an',
      name: 'An',
      password: 'ichi2026',
      role: 'pro',
    });
    userId = user.id;
    const { meeting } = await new MeetingsService(
      dataSource,
      createFakeLiveKit().livekit,
    ).create(
      { userId, name: 'An', kind: 'user', meetingId: null, role: 'pro' },
      { title: 'Họp' },
    );
    meetingId = meeting.id;
  });
  afterEach(async () => {
    process.env.MEETING_FE_URL = fe;
    process.env.LOGIN_TICKET_TTL_MINUTES = ttl;
    if (fe === undefined) delete process.env.MEETING_FE_URL;
    if (ttl === undefined) delete process.env.LOGIN_TICKET_TTL_MINUTES;
    await dataSource.destroy();
  });

  it('cấp vé, chỉ lưu bản băm, đổi được một lần', async () => {
    process.env.MEETING_FE_URL = 'https://meet.example.com/';
    const login = await tickets.issue(userId, {
      id: meetingId,
      expiresAt: null,
    });
    expect(login.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(login.url).toBe(
      'https://meet.example.com/meeting/' +
        meetingId +
        '?ticket=' +
        login.ticket,
    );
    const stored = await dataSource.getRepository(LoginTicketEntity).find();
    expect(stored).toHaveLength(1);
    expect(stored[0].tokenHash).not.toContain(login.ticket);

    const session = await tickets.redeem(login.ticket);
    expect(session).toMatchObject({
      meetingId,
      user: { id: userId, username: 'an' },
    });
    expect(session.accessToken).toEqual(expect.any(String));
    await expect(tickets.redeem(login.ticket)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('hết hạn theo TTL hoặc theo hạn cuộc họp, tuỳ cái nào sớm hơn', async () => {
    process.env.LOGIN_TICKET_TTL_MINUTES = '60';
    const now = new Date('2026-12-01T00:00:00Z');
    const byTtl = await tickets.issue(
      userId,
      { id: meetingId, expiresAt: null },
      now,
    );
    expect(byTtl.expiresAt.toISOString()).toBe('2026-12-01T01:00:00.000Z');
    const meetingEnds = new Date('2026-12-01T00:15:00Z');
    const byMeeting = await tickets.issue(
      userId,
      { id: meetingId, expiresAt: meetingEnds },
      now,
    );
    expect(+byMeeting.expiresAt).toBe(+meetingEnds);
    await expect(
      tickets.redeem(byTtl.ticket, new Date('2026-12-01T01:00:01Z')),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('vé sai định dạng hoặc không tồn tại bị từ chối', async () => {
    for (const bad of ['', 'abc', 'x'.repeat(43), '../'.repeat(15)])
      await expect(tickets.redeem(bad)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
  });

  it('cấp lại cho chủ trì; người khác hoặc cuộc họp đã kết thúc bị từ chối', async () => {
    await new UsersService(dataSource).create(null, {
      username: 'binh',
      name: 'Bình',
      password: 'ichi2026',
    });
    await expect(tickets.issueForHost(meetingId, 'AN')).resolves.toHaveProperty(
      'ticket',
    );
    await expect(tickets.issueForHost(meetingId, 'binh')).rejects.toThrow(
      'không phải chủ trì',
    );
    await expect(tickets.issueForHost(meetingId, 'khong-co')).rejects.toThrow(
      'không phải chủ trì',
    );
    await dataSource
      .getRepository(MeetingEntity)
      .update({ id: meetingId }, { status: 'ended', endedAt: new Date() });
    await expect(tickets.issueForHost(meetingId, 'an')).rejects.toThrow(
      'đã kết thúc',
    );
  });

  it('đọc TTL từ môi trường', () => {
    expect(loginTicketTtlMinutes({})).toBe(1440);
    expect(loginTicketTtlMinutes({ LOGIN_TICKET_TTL_MINUTES: '30' })).toBe(30);
    expect(loginTicketTtlMinutes({ LOGIN_TICKET_TTL_MINUTES: '-1' })).toBe(
      1440,
    );
    expect(loginTicketTtlMinutes({ LOGIN_TICKET_TTL_MINUTES: '999999' })).toBe(
      10080,
    );
  });
});
