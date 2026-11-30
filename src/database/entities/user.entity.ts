import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

/** Hạng tài khoản: basic bị giới hạn thời lượng cuộc họp; pro không giới hạn; admin như pro và đổi được hạng người khác. */
export const USER_ROLES = ['basic', 'pro', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Tài khoản đăng nhập của hệ thống meeting. Khách vào bằng tên không có dòng ở đây. */
// Ràng buộc khai báo cả ở đây (cùng tên với migration) để synchronize không xoá chúng.
@Entity('users')
@Check('chk_users_username_lower', `"username" = lower("username")`)
@Check('chk_users_role', `"role" IN ('basic', 'pro', 'admin')`)
export class UserEntity {
  /** Sinh trong ứng dụng; cũng là identity trong LiveKit. */
  @PrimaryColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  /** Luôn lưu chữ thường; đăng nhập không phân biệt hoa thường. */
  @Column({ type: 'varchar', length: 50, unique: true })
  username: string;

  /** Tự đăng ký luôn là basic; tài khoản có trước migration thêm cột này là admin. */
  @Column({ type: 'varchar', length: 16, default: 'basic' })
  role: UserRole;

  /** Chuỗi băm scrypt (`scrypt$<salt>$<hash>`), không bao giờ trả ra API. */
  @Column({ type: 'varchar', length: 255, select: false })
  password: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy: string | null;

  /** Chỉ để khai báo khóa ngoại created_by/updated_by; dùng createdBy/updatedBy để đọc ghi. */
  @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'created_by',
    foreignKeyConstraintName: 'fk_users_created_by',
  })
  creator?: UserEntity | null;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'updated_by',
    foreignKeyConstraintName: 'fk_users_updated_by',
  })
  updater?: UserEntity | null;
}
