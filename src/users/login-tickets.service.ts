import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DataSource, LessThan } from 'typeorm';
import { meetingJoinUrl } from '../config/env';
import { LoginTicketEntity } from '../database/entities/login-ticket.entity';
import { MeetingEntity } from '../database/entities/meeting.entity';
import { UserEntity } from '../database/entities/user.entity';
import { meetingOpen } from '../meetings/meeting-limits';
import { issueSession, type SessionView } from './users.service';

const DEFAULT_TTL_MINUTES = 1440;
const MAX_TTL_MINUTES = 7 * 1440;
/** 32 byte ngẫu nhiên dạng base64url. */
const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const INVALID_TICKET =
  'Link đăng nhập không hợp lệ, đã hết hạn hoặc đã được sử dụng';

export interface HostLogin {
  /** Link FE vào thẳng cuộc họp (null khi chưa đặt MEETING_FE_URL). */
  url: string | null;
  /** Vé dùng một lần; tự ghép link: <FE>/meeting/<id>?ticket=<vé>. */
  ticket: string;
  expiresAt: Date;
}

/** Thời hạn vé (phút): LOGIN_TICKET_TTL_MINUTES, mặc định 1440 (24 giờ), tối đa 7 ngày. */
export function loginTicketTtlMinutes(env: NodeJS.ProcessEnv = process.env) {
  const value = Number(env.LOGIN_TICKET_TTL_MINUTES);
  return Number.isInteger(value) && value > 0
    ? Math.min(value, MAX_TTL_MINUTES)
    : DEFAULT_TTL_MINUTES;
}

const hashTicket = (ticket: string) =>
  createHash('sha256').update(ticket).digest('hex');

/**
 * Link vào thẳng cuộc họp không cần nhập mật khẩu: hệ thống sales (đã xác thực bằng X-Api-Key) xin vé
 * cho chủ trì; FE đổi vé lấy phiên đăng nhập như /auth/login. Vé dùng một lần, hết hạn theo
 * LOGIN_TICKET_TTL_MINUTES và không quá hạn của cuộc họp.
 */
@Injectable()
export class LoginTicketsService {
  constructor(private readonly dataSource: DataSource) {}

  private get repo() {
    return this.dataSource.getRepository(LoginTicketEntity);
  }

  /** Cấp vé cho tài khoản vào cuộc họp. Route gọi hàm này tự xác thực (API key). */
  async issue(
    userId: string,
    meeting: Pick<MeetingEntity, 'id' | 'expiresAt'>,
    now = new Date(),
  ): Promise<HostLogin> {
    let expiresAt = new Date(+now + loginTicketTtlMinutes() * 60_000);
    if (meeting.expiresAt && +meeting.expiresAt < +expiresAt)
      expiresAt = new Date(meeting.expiresAt);
    const ticket = randomBytes(32).toString('base64url');
    // Dọn vé hết hạn lâu rồi (giữ 7 ngày để tra cứu).
    await this.repo.delete({
      expiresAt: LessThan(new Date(+now - MAX_TTL_MINUTES * 60_000)),
    });
    await this.repo.insert({
      id: randomUUID(),
      tokenHash: hashTicket(ticket),
      userId,
      meetingId: meeting.id,
      expiresAt,
      usedAt: null,
    });
    const joinUrl = meetingJoinUrl(meeting.id);
    return {
      url: joinUrl ? joinUrl + '?ticket=' + ticket : null,
      ticket,
      expiresAt,
    };
  }

  /**
   * Cấp lại link cho chủ trì của cuộc họp (B2: hệ thống sales có mã cuộc họp + username).
   * Chỉ chủ trì hiện tại; cuộc họp phải còn diễn ra.
   */
  async issueForHost(meetingId: string, username: string) {
    const meeting = await this.dataSource
      .getRepository(MeetingEntity)
      .findOneBy({ id: meetingId });
    if (!meeting || meeting.deletedAt)
      throw new NotFoundException('Cuộc họp không tồn tại');
    if (!meetingOpen(meeting))
      throw new NotFoundException('Cuộc họp đã kết thúc');
    const user = await this.dataSource
      .getRepository(UserEntity)
      .findOneBy({ username: username.toLowerCase() });
    if (!user || user.id !== meeting.hostId)
      throw new ForbiddenException(
        'Tài khoản này không phải chủ trì của cuộc họp',
      );
    return this.issue(user.id, meeting);
  }

  /** Đổi vé lấy phiên đăng nhập (một lần). Trả thêm meetingId để FE vào phòng. */
  async redeem(
    ticket: string,
    now = new Date(),
  ): Promise<SessionView & { meetingId: string }> {
    if (!TICKET_PATTERN.test(ticket))
      throw new UnauthorizedException(INVALID_TICKET);
    const tokenHash = hashTicket(ticket);
    const found = await this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(LoginTicketEntity);
      // Khoá dòng: hai request cùng vé thì chỉ một bên dùng được.
      const row = await repo.findOne({
        where: { tokenHash },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row || row.usedAt || +row.expiresAt <= +now) return null;
      await repo.update({ id: row.id }, { usedAt: now });
      return row;
    });
    if (!found) throw new UnauthorizedException(INVALID_TICKET);
    const user = await this.dataSource
      .getRepository(UserEntity)
      .findOneBy({ id: found.userId });
    if (!user) throw new UnauthorizedException(INVALID_TICKET);
    return { ...issueSession(user), meetingId: found.meetingId };
  }
}
