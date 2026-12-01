import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, ILike } from 'typeorm';
import { isSystemAdmin, type MeetingUser } from '../auth/auth.types';
import { hashPassword, verifyPassword } from '../auth/password';
import { signToken } from '../auth/tokens';
import { UserEntity, type UserRole } from '../database/entities/user.entity';
import type { CreateUserDto, RegisterDto, UpdateMeDto } from './dto/user.dto';

export interface UserView {
  id: string;
  name: string;
  username: string;
  role: UserRole;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}

const INVALID_LOGIN = 'Tên đăng nhập hoặc mật khẩu không đúng';
const ADMIN_ONLY = 'Chỉ quản trị viên được thực hiện thao tác này';

/** Mật khẩu mặc định của tài khoản tạo tự động kèm cuộc họp; người dùng nên đổi sau khi đăng nhập. */
export const DEFAULT_USER_PASSWORD = 'ichi2026';

/** Phiên đăng nhập trả cho FE (dùng chung cho đăng nhập và đăng ký). */
export interface SessionView {
  accessToken: string;
  expiresAt: string;
  user: { id: string; name: string; username: string; role: UserRole };
}

/**
 * Tài khoản của hệ thống meeting. Ai cũng tự đăng ký được (hạng basic); chỉ admin tạo tài khoản
 * cho người khác và đổi hạng.
 */
@Injectable()
export class UsersService {
  private dummyHash?: Promise<string>;

  constructor(private readonly dataSource: DataSource) {}

  private get repo() {
    return this.dataSource.getRepository(UserEntity);
  }

  async login(username: string, password: string) {
    const user = await this.repo.findOne({
      where: { username: username.toLowerCase() },
      select: {
        id: true,
        name: true,
        username: true,
        role: true,
        password: true,
      },
    });
    // Vẫn băm khi không có tài khoản để thời gian phản hồi không lộ tên đăng nhập tồn tại.
    this.dummyHash ??= hashPassword(randomUUID());
    const ok = await verifyPassword(
      password,
      user?.password ?? (await this.dummyHash),
    );
    if (!user || !ok) throw new UnauthorizedException(INVALID_LOGIN);
    return issueSession(user);
  }

  /** Tự đăng ký (công khai): luôn là basic, đăng nhập luôn. */
  async register(dto: RegisterDto): Promise<SessionView> {
    const user = await this.create(null, { ...dto, role: 'basic' });
    return issueSession(user);
  }

  /** Admin tạo tài khoản cho người khác. */
  async createByAdmin(actor: MeetingUser, dto: CreateUserDto) {
    if (!isSystemAdmin(actor)) throw new ForbiddenException(ADMIN_ONLY);
    return this.create(actor, dto);
  }

  /**
   * Admin đổi hạng tài khoản; có hiệu lực ở request kế tiếp (guard đọc hạng từ DB).
   * Không đổi hạn của cuộc họp đã tạo. Luôn phải còn ít nhất một admin.
   */
  async setRole(
    actor: MeetingUser,
    id: string,
    role: UserRole,
  ): Promise<UserView> {
    if (!isSystemAdmin(actor)) throw new ForbiddenException(ADMIN_ONLY);
    return this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(UserEntity);
      // Khóa mọi admin để hai người không cùng lúc hạ hạng nhau tới khi hết admin.
      const admins = await repo.find({
        where: { role: 'admin' },
        lock: { mode: 'pessimistic_write' },
      });
      const user = await repo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) throw new NotFoundException('Tài khoản không tồn tại');
      if (user.role === 'admin' && role !== 'admin' && admins.length <= 1) {
        throw new ConflictException('Phải còn ít nhất một quản trị viên');
      }
      user.role = role;
      user.updatedBy = actor.userId;
      return toUserView(await repo.save(user));
    });
  }

  /** actor null: tạo từ CLI hoặc tự đăng ký. Hạng mặc định basic. */
  async create(
    actor: MeetingUser | null,
    dto: CreateUserDto,
  ): Promise<UserView> {
    const username = dto.username.toLowerCase();
    if (await this.repo.existsBy({ username })) {
      throw new ConflictException('Tên đăng nhập đã tồn tại');
    }
    const user = await this.repo.save(
      this.repo.create({
        id: randomUUID(),
        name: dto.name,
        username,
        password: await hashPassword(dto.password),
        role: dto.role ?? 'basic',
        createdBy: actor?.userId ?? null,
        updatedBy: actor?.userId ?? null,
      }),
    );
    return toUserView(user);
  }

  /**
   * Lấy tài khoản theo tên đăng nhập, chưa có thì tạo (hạng basic, mật khẩu mặc định).
   * Không kiểm quyền: route gọi hàm này tự xác thực (API key của hệ thống sales).
   * Đã có thì giữ nguyên (không đổi tên hiển thị, mật khẩu). Gọi đồng thời cùng tên đăng nhập:
   * bên thua ràng buộc unique đọc lại tài khoản bên kia vừa tạo.
   */
  async findOrCreate(
    actor: MeetingUser | null,
    dto: { username: string; name: string },
  ): Promise<{ user: UserView; created: boolean }> {
    const username = dto.username.toLowerCase();
    const existing = await this.repo.findOneBy({ username });
    if (existing) return { user: toUserView(existing), created: false };
    try {
      const user = await this.create(actor, {
        username,
        name: dto.name,
        password: DEFAULT_USER_PASSWORD,
      });
      return { user, created: true };
    } catch (error) {
      const raced = await this.repo.findOneBy({ username });
      if (raced) return { user: toUserView(raced), created: false };
      throw error;
    }
  }

  async list(q?: string): Promise<UserView[]> {
    const users = await this.repo.find({
      where: q
        ? [
            { name: ILike(`%${escapeLike(q)}%`) },
            { username: ILike(`%${escapeLike(q)}%`) },
          ]
        : {},
      order: { name: 'ASC' },
      take: 50,
    });
    return users.map(toUserView);
  }

  async me(user: MeetingUser): Promise<UserView> {
    return toUserView(await this.repo.findOneByOrFail({ id: user.userId }));
  }

  async updateMe(actor: MeetingUser, dto: UpdateMeDto): Promise<UserView> {
    if (dto.name === undefined && dto.password === undefined) {
      throw new BadRequestException('Chọn ít nhất một thông tin cần đổi');
    }
    const user = await this.repo.findOneOrFail({
      where: { id: actor.userId },
      select: {
        id: true,
        name: true,
        username: true,
        role: true,
        password: true,
        createdAt: true,
        updatedAt: true,
        createdBy: true,
        updatedBy: true,
      },
    });
    if (dto.password !== undefined) {
      if (
        !dto.currentPassword ||
        !(await verifyPassword(dto.currentPassword, user.password))
      ) {
        throw new BadRequestException('Mật khẩu hiện tại không đúng');
      }
      user.password = await hashPassword(dto.password);
    }
    if (dto.name !== undefined) user.name = dto.name;
    user.updatedBy = actor.userId;
    return toUserView(await this.repo.save(user));
  }
}

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function issueSession(
  user: Pick<UserEntity, 'id' | 'name' | 'username' | 'role'>,
): SessionView {
  const { accessToken, expiresAt } = signToken({
    sub: user.id,
    typ: 'user',
    name: user.name,
  });
  return {
    accessToken,
    expiresAt,
    user: {
      id: user.id,
      name: user.name,
      username: user.username,
      role: user.role,
    },
  };
}

function toUserView(user: UserEntity): UserView {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    createdBy: user.createdBy,
    updatedBy: user.updatedBy,
  };
}
