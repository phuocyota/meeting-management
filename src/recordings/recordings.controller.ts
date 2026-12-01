import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { MeetingUser } from '../auth/auth.types';
import { AllowGuest, CurrentUser } from '../auth/decorators';
import {
  CreateRecordingScheduleDto,
  ListRecordingsQueryDto,
  MeetingRecordingsQueryDto,
  PlaybackUrlDto,
  StartRecordingDto,
} from './dto/recording.dto';
import { RecordingSchedulesService } from './recording-schedules.service';
import { RecordingsService } from './recordings.service';

const lower = (value: string) => value.toLowerCase();

// Route bắt đầu/dừng/lịch có @AllowGuest vì khách làm được đồng chủ trì; service kiểm vai trò theo DB.
// Xem lại/tải/xoá chỉ dành cho tài khoản.
@ApiTags('Ghi hình')
@ApiBearerAuth('access-token')
@Controller()
export class RecordingsController {
  constructor(
    private readonly recordings: RecordingsService,
    private readonly schedules: RecordingSchedulesService,
  ) {}

  @AllowGuest()
  @Get('meetings/:id/recordings/current')
  @ApiOperation({
    summary:
      'Trạng thái ghi hình hiện tại và lịch tự ghi đang chờ (mọi thành viên đã vào); canManage: được bấm ghi/dừng',
  })
  current(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.recordings.current(user, lower(id));
  }

  @AllowGuest()
  @Post('meetings/:id/recordings')
  @ApiOperation({
    summary:
      'Chủ trì/đồng chủ trì bắt đầu ghi hình (Room Composite, MP4). 201: tạo mới; 200: cuộc họp đang ghi sẵn',
  })
  async start(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StartRecordingDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.recordings.start(user, lower(id), dto.layout);
    res.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result;
  }

  @Get('meetings/:id/recordings')
  @ApiOperation({
    summary:
      'Bản ghi của cuộc họp (chủ sở hữu, chủ trì hiện tại, system admin)',
  })
  list(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: MeetingRecordingsQueryDto,
  ) {
    return this.recordings.listForMeeting(user, lower(id), query.status);
  }

  @Get('meetings/:id/recordings/:recordingId')
  @ApiOperation({ summary: 'Chi tiết bản ghi' })
  detail(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
  ) {
    return this.recordings.detail(user, lower(id), lower(recordingId));
  }

  @AllowGuest()
  @Post('meetings/:id/recordings/:recordingId/stop')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Chủ trì/đồng chủ trì dừng ghi hình (gọi lại vẫn an toàn)',
  })
  stop(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
  ) {
    return this.recordings.stop(user, lower(id), lower(recordingId));
  }

  @Post('meetings/:id/recordings/:recordingId/playback-url')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Link xem/tải ngắn hạn (đường dẫn tương đối với base URL của API, kèm token)',
  })
  playbackUrl(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
    @Body() dto: PlaybackUrlDto,
  ) {
    return this.recordings.playbackUrl(
      user,
      lower(id),
      lower(recordingId),
      dto.purpose,
    );
  }

  @Delete('meetings/:id/recordings/:recordingId')
  @ApiOperation({
    summary: 'Chủ sở hữu hoặc system admin xoá bản ghi (xoá cả file)',
  })
  remove(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
  ) {
    return this.recordings.remove(user, lower(id), lower(recordingId));
  }

  @AllowGuest()
  @Post('meetings/:id/recording-schedules')
  @ApiOperation({
    summary:
      'Hẹn tự ghi hình (mặc định lúc cuộc họp đã lên lịch bắt đầu); mỗi cuộc họp tối đa một lịch đang chờ',
  })
  createSchedule(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateRecordingScheduleDto,
  ) {
    return this.schedules.create(user, lower(id), dto);
  }

  @AllowGuest()
  @Get('meetings/:id/recording-schedules')
  @ApiOperation({
    summary: 'Các lịch tự ghi hình của cuộc họp (chủ trì/đồng chủ trì)',
  })
  listSchedules(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.schedules.list(user, lower(id));
  }

  @AllowGuest()
  @Delete('meetings/:id/recording-schedules/:scheduleId')
  @ApiOperation({ summary: 'Huỷ lịch tự ghi hình đang chờ' })
  cancelSchedule(
    @CurrentUser() user: MeetingUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('scheduleId', ParseUUIDPipe) scheduleId: string,
  ) {
    return this.schedules.cancel(user, lower(id), lower(scheduleId));
  }

  @Get('recordings')
  @ApiOperation({ summary: 'Thư viện bản ghi của tôi (system admin: tất cả)' })
  listMine(
    @CurrentUser() user: MeetingUser,
    @Query() query: ListRecordingsQueryDto,
  ) {
    return this.recordings.listMine(user, query);
  }
}
