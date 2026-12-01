import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { MeetingEntity } from './meeting.entity';
import { UserEntity } from './user.entity';

/**
 * Vé đăng nhập dùng một lần cho link vào thẳng cuộc họp (hệ thống sales cấp qua X-Api-Key).
 * Chỉ lưu SHA-256 của vé: lộ DB cũng không dùng lại được.
 * Ràng buộc khai báo cả ở đây (cùng tên với migration) để synchronize không xoá chúng.
 */
@Entity('login_tickets')
@Unique('uq_login_tickets_token_hash', ['tokenHash'])
@Index('idx_login_tickets_expires', ['expiresAt'])
export class LoginTicketEntity {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'token_hash', type: 'varchar', length: 64 })
  tokenHash: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
  usedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'fk_login_tickets_user',
  })
  user?: UserEntity;

  @ManyToOne(() => MeetingEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'meeting_id',
    foreignKeyConstraintName: 'fk_login_tickets_meeting',
  })
  meeting?: MeetingEntity;
}
