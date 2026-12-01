import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { MeetingEntity } from './meeting.entity';

export const RECORDING_SCHEDULE_STATUSES = [
  'scheduled',
  'started',
  'cancelled',
  'skipped',
  'failed',
] as const;
export type RecordingScheduleStatus =
  (typeof RECORDING_SCHEDULE_STATUSES)[number];

/** Hẹn tự ghi hình (thường là lúc cuộc họp đã lên lịch bắt đầu). Mỗi cuộc họp tối đa một lịch đang chờ. */
@Entity('meeting_recording_schedules')
@Index('idx_meeting_recording_schedules_due', ['status', 'startAt'])
@Index('uq_meeting_recording_schedules_pending', ['meetingId'], {
  unique: true,
  where: `"status" = 'scheduled'`,
})
@Check(
  'chk_meeting_recording_schedules_status',
  `"status" IN ('scheduled', 'started', 'cancelled', 'skipped', 'failed')`,
)
@Check(
  'chk_meeting_recording_schedules_duration',
  `"duration_minutes" IS NULL OR "duration_minutes" BETWEEN 1 AND 1440`,
)
export class MeetingRecordingScheduleEntity {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId: string;

  @Column({ name: 'start_at', type: 'timestamptz' })
  startAt: Date;

  /** Tự dừng sau số phút này kể từ giờ hẹn; null: ghi tới khi dừng tay/kết thúc họp. */
  @Column({ name: 'duration_minutes', type: 'integer', nullable: true })
  durationMinutes: number | null;

  @Column({ type: 'varchar', length: 32 })
  layout: string;

  @Column({ type: 'varchar', length: 16 })
  status: RecordingScheduleStatus;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @Column({
    name: 'created_by_name',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  createdByName: string | null;

  @Column({ name: 'recording_id', type: 'uuid', nullable: true })
  recordingId: string | null;

  @Column({ type: 'integer', default: 0 })
  attempts: number;

  @Column({ name: 'last_error', type: 'varchar', length: 64, nullable: true })
  lastError: string | null;

  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true })
  cancelledBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => MeetingEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'meeting_id',
    foreignKeyConstraintName: 'fk_meeting_recording_schedules_meeting',
  })
  meeting?: MeetingEntity;
}
