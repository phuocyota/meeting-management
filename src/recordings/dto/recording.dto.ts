import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { RECORDING_LAYOUTS, type RecordingLayout } from '../recording-config';
import { RECORDING_STATUSES, type RecordingStatus } from '../recording-state';

export class StartRecordingDto {
  @ApiPropertyOptional({
    description:
      'Bố cục: speaker (ưu tiên chia sẻ màn hình, mặc định) hoặc grid',
    enum: RECORDING_LAYOUTS,
  })
  @IsOptional()
  @IsIn(RECORDING_LAYOUTS)
  layout?: RecordingLayout;
}

export class PlaybackUrlDto {
  @ApiProperty({
    enum: ['playback', 'download'],
    description: 'Xem trực tiếp hoặc tải về',
  })
  @IsIn(['playback', 'download'])
  purpose: 'playback' | 'download';
}

export class MeetingRecordingsQueryDto {
  @ApiPropertyOptional({
    enum: RECORDING_STATUSES,
    description: 'Mặc định: mọi trạng thái trừ deleted',
  })
  @IsOptional()
  @IsIn(RECORDING_STATUSES)
  status?: RecordingStatus;
}

export class ListRecordingsQueryDto extends MeetingRecordingsQueryDto {
  @ApiPropertyOptional({ description: 'Lọc theo cuộc họp' })
  @IsOptional()
  @IsUUID('all')
  meetingId?: string;

  @ApiPropertyOptional({ description: 'Chỉ system admin: lọc theo chủ sở hữu' })
  @IsOptional()
  @IsUUID('all')
  ownerId?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: 'nextCursor của trang trước' })
  @IsOptional()
  @IsString()
  cursor?: string;
}

export class CreateRecordingScheduleDto {
  @ApiPropertyOptional({
    description:
      'Giờ bắt đầu ghi (ISO 8601 có múi giờ). Bỏ trống: dùng giờ bắt đầu đã hẹn của cuộc họp',
    type: String,
    format: 'date-time',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate({ message: 'startAt phải là thời điểm hợp lệ (ISO 8601)' })
  startAt?: Date;

  @ApiPropertyOptional({
    description:
      'Tự dừng sau số phút này kể từ giờ hẹn; bỏ trống: ghi tới khi dừng tay/kết thúc họp',
    minimum: 1,
    maximum: 1440,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  durationMinutes?: number;

  @ApiPropertyOptional({ enum: RECORDING_LAYOUTS })
  @IsOptional()
  @IsIn(RECORDING_LAYOUTS)
  layout?: RecordingLayout;
}
