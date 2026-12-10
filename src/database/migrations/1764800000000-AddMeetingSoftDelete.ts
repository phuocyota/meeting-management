import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Xoá mềm cuộc họp (`meetings.deleted_at`, `deleted_by`): cuộc họp đã xoá luôn ở trạng thái ended.
 * Tên ràng buộc trùng entity để synchronize không xoá. IF NOT EXISTS: synchronize có thể đã áp dụng trước.
 */
export class AddMeetingSoftDelete1764800000000 implements MigrationInterface {
  name = 'AddMeetingSoftDelete1764800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "deleted_at" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "deleted_by" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "meetings" DROP CONSTRAINT IF EXISTS "chk_meetings_deleted"`,
    );
    await queryRunner.query(
      `ALTER TABLE "meetings" ADD CONSTRAINT "chk_meetings_deleted" CHECK ("deleted_at" IS NULL OR "status" = 'ended')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "meetings" DROP CONSTRAINT IF EXISTS "chk_meetings_deleted"`,
    );
    await queryRunner.query(
      `ALTER TABLE "meetings" DROP COLUMN IF EXISTS "deleted_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "meetings" DROP COLUMN IF EXISTS "deleted_at"`,
    );
  }
}
