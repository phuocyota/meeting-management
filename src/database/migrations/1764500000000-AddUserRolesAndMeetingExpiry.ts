import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Hạng tài khoản (`users.role`) và hạn cuộc họp (`meetings.expires_at`).
 * - Tài khoản có trước migration thành admin; tài khoản mới mặc định basic.
 *   Chỉ nâng lên admin khi chính migration này thêm cột: nếu synchronize đã thêm cột trước (mặc định basic)
 *   thì không đoán được dòng nào là tài khoản cũ, phải đặt hạng bằng `npm run user:create`/màn quản trị.
 * - IF NOT EXISTS: synchronize có thể đã áp dụng thay đổi trước.
 */
export class AddUserRolesAndMeetingExpiry1764500000000 implements MigrationInterface {
  name = 'AddUserRolesAndMeetingExpiry1764500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'role'
        ) THEN
          ALTER TABLE "users" ADD COLUMN "role" varchar(16) NOT NULL DEFAULT 'admin';
          ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'basic';
        END IF;
      END $$
    `);
    await queryRunner.query(
      `ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "chk_users_role"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD CONSTRAINT "chk_users_role" CHECK ("role" IN ('basic', 'pro', 'admin'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "expires_at" timestamptz NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_meetings_status_expires" ON "meetings" ("status", "expires_at")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_meetings_status_expires"`,
    );
    await queryRunner.query(
      `ALTER TABLE "meetings" DROP COLUMN IF EXISTS "expires_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "chk_users_role"`,
    );
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "role"`);
  }
}
