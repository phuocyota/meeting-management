import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { MeetingRecordingEntity } from './meeting-recording.entity';

export type RecordingEventDetail = Record<
  string,
  string | number | boolean | null
>;

/** Nhật ký ghi hình: webhook egress (id = id sự kiện LiveKit, dùng để bỏ sự kiện trùng) và thao tác API. */
@Entity('meeting_recording_events')
@Index('idx_meeting_recording_events_recording', ['recordingId', 'createdAt'])
export class MeetingRecordingEventEntity {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  id: string;

  @Column({ name: 'recording_id', type: 'uuid', nullable: true })
  recordingId: string | null;

  @Column({ type: 'varchar', length: 32 })
  type: string;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId: string | null;

  @Column({
    name: 'egress_status',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  egressStatus: string | null;

  @Column({ type: 'jsonb', nullable: true })
  detail: RecordingEventDetail | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @ManyToOne(() => MeetingRecordingEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'recording_id',
    foreignKeyConstraintName: 'fk_meeting_recording_events_recording',
  })
  recording?: MeetingRecordingEntity;
}
