import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Vé đăng nhập dùng một lần (link vào thẳng cuộc họp cho hệ thống sales).
 * Tên ràng buộc trùng entity để synchronize không xoá. IF NOT EXISTS: synchronize có thể đã tạo bảng trước.
 */
export class CreateLoginTickets1764700000000 implements MigrationInterface {
  name = 'CreateLoginTickets1764700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "login_tickets" (
        "id" uuid PRIMARY KEY,
        "token_hash" varchar(64) NOT NULL,
        "user_id" uuid NOT NULL,
        "meeting_id" uuid NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "used_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    const constraints: Array<[string, string]> = [
      ['uq_login_tickets_token_hash', 'UNIQUE ("token_hash")'],
      [
        'fk_login_tickets_user',
        'FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE',
      ],
      [
        'fk_login_tickets_meeting',
        'FOREIGN KEY ("meeting_id") REFERENCES "meetings" ("id") ON DELETE CASCADE',
      ],
    ];
    for (const [name, definition] of constraints) {
      await queryRunner.query(
        `ALTER TABLE "login_tickets" DROP CONSTRAINT IF EXISTS "${name}"`,
      );
      await queryRunner.query(
        `ALTER TABLE "login_tickets" ADD CONSTRAINT "${name}" ${definition}`,
      );
    }
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_login_tickets_expires" ON "login_tickets" ("expires_at")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "login_tickets"`);
  }
}
