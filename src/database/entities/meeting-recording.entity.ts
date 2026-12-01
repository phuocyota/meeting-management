import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import type { RecordingStatus } from '../../recordings/recording-state';
import { MeetingEntity } from './meeting.entity';

export type RecordingStorageKind = 'local' | 'nas' | 's3';

/** Một lần ghi hình (Room Composite Egress → MP4) của cuộc họp. */
// Ràng buộc khai báo cả ở đây (cùng tên với migration) để synchronize không xoá chúng.
@Entity('meeting_recordings')
@Index('idx_meeting_recordings_meeting_created', ['meetingId', 'createdAt'])
@Index('idx_meeting_recordings_owner_status', ['ownerId', 'status'])
@Index('idx_meeting_recordings_status', ['status'])
@Unique('uq_meeting_recordings_egress', ['egressId'])
@Unique('uq_meeting_recordings_storage_key', ['storageKey'])
/** Mỗi cuộc họp chỉ có một bản ghi đang chạy. */
@Index('uq_meeting_recordings_active', ['meetingId'], {
  unique: true,
  where: `"status" IN ('starting', 'active', 'stopping')`,
})
@Check(
  'chk_meeting_recordings_status',
  `"status" IN ('starting', 'active', 'stopping', 'completed', 'failed', 'deleted')`,
)
@Check(
  'chk_meeting_recordings_storage',
  `"storage_kind" IN ('local', 'nas', 's3')`,
)
@Check(
  'chk_meeting_recordings_deleted',
  `("status" = 'deleted') = ("deleted_at" IS NOT NULL)`,
)
export class MeetingRecordingEntity {
  /** Sinh trong ứng dụng; nằm trong storage_key nên khớp được egress khi chưa kịp lưu egress_id. */
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId: string;

  @Column({ name: 'room_name', type: 'varchar', length: 80 })
  roomName: string;

  /** Chủ trì lúc bắt đầu ghi: chủ sở hữu bản ghi, tính quota. */
  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId: string;

  @Column({ name: 'egress_id', type: 'varchar', length: 64, nullable: true })
  egressId: string | null;

  @Column({ type: 'varchar', length: 16 })
  status: RecordingStatus;

  @Column({ type: 'varchar', length: 32 })
  layout: string;

  @Column({ name: 'storage_kind', type: 'varchar', length: 8 })
  storageKind: RecordingStorageKind;

  @Column({ name: 'storage_key', type: 'varchar', length: 512 })
  storageKey: string;

  /** bigint: TypeORM trả chuỗi. */
  @Column({ name: 'size_bytes', type: 'bigint', nullable: true })
  sizeBytes: string | null;

  @Column({ name: 'duration_ms', type: 'bigint', nullable: true })
  durationMs: string | null;

  /** Người bấm ghi hoặc người tạo lịch tự ghi (có thể là khách đồng chủ trì). */
  @Column({ name: 'started_by', type: 'uuid' })
  startedBy: string;

  @Column({
    name: 'started_by_name',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  startedByName: string | null;

  @Column({ name: 'stopped_by', type: 'uuid', nullable: true })
  stoppedBy: string | null;

  @Column({
    name: 'stopped_reason',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  stoppedReason: string | null;

  /** Tự dừng lúc này (lịch tự ghi có thời lượng); null: không đặt. */
  @Column({ name: 'stop_at', type: 'timestamptz', nullable: true })
  stopAt: Date | null;

  @Column({ name: 'requested_at', type: 'timestamptz' })
  requestedAt: Date;

  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt: Date | null;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  @Column({
    name: 'egress_status',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  egressStatus: string | null;

  /** EgressInfo.updatedAt (nano giây) của sự kiện đã áp dụng: bỏ qua sự kiện cũ hơn. */
  @Column({ name: 'egress_updated_at', type: 'bigint', nullable: true })
  egressUpdatedAt: string | null;

  @Column({ name: 'error_code', type: 'varchar', length: 64, nullable: true })
  errorCode: string | null;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage: string | null;

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  @Column({ name: 'deleted_by', type: 'uuid', nullable: true })
  deletedBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => MeetingEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'meeting_id',
    foreignKeyConstraintName: 'fk_meeting_recordings_meeting',
  })
  meeting?: MeetingEntity;
}
