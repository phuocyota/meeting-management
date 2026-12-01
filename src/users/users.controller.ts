import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { MeetingUser } from '../auth/auth.types';
import { CurrentUser, Public } from '../auth/decorators';
import {
  CreateUserDto,
  ListUsersQueryDto,
  LoginDto,
  RegisterDto,
  TicketLoginDto,
  UpdateMeDto,
  UpdateRoleDto,
} from './dto/user.dto';
import { LoginTicketsService } from './login-tickets.service';
import { UsersService } from './users.service';

@ApiTags('Đăng nhập')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly users: UsersService,
    private readonly tickets: LoginTicketsService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Đăng nhập bằng tên đăng nhập và mật khẩu' })
  login(@Body() dto: LoginDto) {
    return this.users.login(dto.username, dto.password);
  }

  @Public()
  @Post('ticket')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Đổi vé trong link vào thẳng cuộc họp lấy phiên đăng nhập (như /auth/login, kèm meetingId). Vé dùng một lần',
  })
  ticket(@Body() dto: TicketLoginDto) {
    return this.tickets.redeem(dto.ticket);
  }

  @Public()
  @Post('register')
  @ApiOperation({
    summary:
      'Tự tạo tài khoản (hạng basic) và đăng nhập luôn; trả phiên như /auth/login',
  })
  register(@Body() dto: RegisterDto) {
    return this.users.register(dto);
  }

  @Get('me')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Tài khoản đang đăng nhập' })
  me(@CurrentUser() user: MeetingUser) {
    return this.users.me(user);
  }

  @Patch('me')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Đổi tên hiển thị hoặc mật khẩu của tôi' })
  updateMe(@CurrentUser() user: MeetingUser, @Body() dto: UpdateMeDto) {
    return this.users.updateMe(user, dto);
  }
}

@ApiTags('Tài khoản')
@ApiBearerAuth('access-token')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Post()
  @ApiOperation({
    summary:
      'Admin tạo tài khoản cho người khác (chọn được hạng; người tạo ghi vào created_by)',
  })
  create(@CurrentUser() user: MeetingUser, @Body() dto: CreateUserDto) {
    return this.users.createByAdmin(user, dto);
  }

  @Patch(':id/role')
  @ApiOperation({
    summary:
      'Admin đổi hạng tài khoản (basic: cuộc họp giới hạn thời lượng; pro/admin: không giới hạn)',
  })
  setRole(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRoleDto,
  ) {
    return this.users.setRole(user, id.toLowerCase(), dto.role);
  }

  @Get()
  @ApiOperation({
    summary:
      'Tìm tài khoản theo tên/tên đăng nhập (tối đa 50), dùng để chọn đồng chủ trì',
  })
  list(@Query() query: ListUsersQueryDto) {
    return this.users.list(query.q);
  }
}
