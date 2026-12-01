import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Ghi hình cuộc họp: bản ghi (meeting_recordings), nhật ký/sự kiện webhook (meeting_recording_events),
 * lịch tự ghi hình (meeting_recording_schedules). Tên ràng buộc trùng entity để synchronize không xoá.
 * IF NOT EXISTS: synchronize có thể đã tạo bảng trước.
 */
export class CreateMeetingRecordings1764600000000 implements MigrationInterface {
  name = 'CreateMeetingRecordings1764600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "meeting_recordings" (
        "id" uuid PRIMARY KEY,
        "meeting_id" uuid NOT NULL,
        "room_name" varchar(80) NOT NULL,
        "owner_id" uuid NOT NULL,
        "egress_id" varchar(64) NULL,
        "status" varchar(16) NOT NULL,
        "layout" varchar(32) NOT NULL,
        "storage_kind" varchar(8) NOT NULL,
        "storage_key" varchar(512) NOT NULL,
        "size_bytes" bigint NULL,
        "duration_ms" bigint NULL,
        "started_by" uuid NOT NULL,
        "started_by_name" varchar(100) NULL,
        "stopped_by" uuid NULL,
        "stopped_reason" varchar(32) NULL,
        "stop_at" timestamptz NULL,
        "requested_at" timestamptz NOT NULL,
        "started_at" timestamptz NULL,
        "ended_at" timestamptz NULL,
        "egress_status" varchar(32) NULL,
        "egress_updated_at" bigint NULL,
        "error_code" varchar(64) NULL,
        "error_message" text NULL,
        "deleted_at" timestamptz NULL,
        "deleted_by" uuid NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "meeting_recording_events" (
        "id" varchar(64) PRIMARY KEY,
        "recording_id" uuid NULL,
        "type" varchar(32) NOT NULL,
        "actor_id" uuid NULL,
        "egress_status" varchar(32) NULL,
        "detail" jsonb NULL,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "meeting_recording_schedules" (
        "id" uuid PRIMARY KEY,
        "meeting_id" uuid NOT NULL,
        "start_at" timestamptz NOT NULL,
        "duration_minutes" integer NULL,
        "layout" varchar(32) NOT NULL,
        "status" varchar(16) NOT NULL,
        "created_by" uuid NOT NULL,
        "created_by_name" varchar(100) NULL,
        "recording_id" uuid NULL,
        "attempts" integer NOT NULL DEFAULT 0,
        "last_error" varchar(64) NULL,
        "cancelled_by" uuid NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    const constraints: Array<[string, string, string]> = [
      [
        'meeting_recordings',
        'fk_meeting_recordings_meeting',
        'FOREIGN KEY ("meeting_id") REFERENCES "meetings" ("id") ON DELETE RESTRICT',
      ],
      [
        'meeting_recordings',
        'uq_meeting_recordings_egress',
        'UNIQUE ("egress_id")',
      ],
      [
        'meeting_recordings',
        'uq_meeting_recordings_storage_key',
        'UNIQUE ("storage_key")',
      ],
      [
        'meeting_recordings',
        'chk_meeting_recordings_status',
        `CHECK ("status" IN ('starting', 'active', 'stopping', 'completed', 'failed', 'deleted'))`,
      ],
      [
        'meeting_recordings',
        'chk_meeting_recordings_storage',
        `CHECK ("storage_kind" IN ('local', 'nas', 's3'))`,
      ],
      [
        'meeting_recordings',
        'chk_meeting_recordings_deleted',
        `CHECK (("status" = 'deleted') = ("deleted_at" IS NOT NULL))`,
      ],
      [
        'meeting_recording_events',
        'fk_meeting_recording_events_recording',
        'FOREIGN KEY ("recording_id") REFERENCES "meeting_recordings" ("id") ON DELETE CASCADE',
      ],
      [
        'meeting_recording_schedules',
        'fk_meeting_recording_schedules_meeting',
        'FOREIGN KEY ("meeting_id") REFERENCES "meetings" ("id") ON DELETE RESTRICT',
      ],
      [
        'meeting_recording_schedules',
        'chk_meeting_recording_schedules_status',
        `CHECK ("status" IN ('scheduled', 'started', 'cancelled', 'skipped', 'failed'))`,
      ],
      [
        'meeting_recording_schedules',
        'chk_meeting_recording_schedules_duration',
        `CHECK ("duration_minutes" IS NULL OR "duration_minutes" BETWEEN 1 AND 1440)`,
      ],
    ];
    for (const [table, name, definition] of constraints) {
      await queryRunner.query(
        `ALTER TABLE "` + table + `" DROP CONSTRAINT IF EXISTS "` + name + `"`,
      );
      await queryRunner.query(
        `ALTER TABLE "` +
          table +
          `" ADD CONSTRAINT "` +
          name +
          `" ` +
          definition,
      );
    }

    const indexes = [
      `CREATE INDEX IF NOT EXISTS "idx_meeting_recordings_meeting_created" ON "meeting_recordings" ("meeting_id", "created_at")`,
      `CREATE INDEX IF NOT EXISTS "idx_meeting_recordings_owner_status" ON "meeting_recordings" ("owner_id", "status")`,
      `CREATE INDEX IF NOT EXISTS "idx_meeting_recordings_status" ON "meeting_recordings" ("status")`,
      // Mỗi cuộc họp chỉ có một bản ghi đang chạy.
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_meeting_recordings_active" ON "meeting_recordings" ("meeting_id") WHERE "status" IN ('starting', 'active', 'stopping')`,
      `CREATE INDEX IF NOT EXISTS "idx_meeting_recording_events_recording" ON "meeting_recording_events" ("recording_id", "created_at")`,
      `CREATE INDEX IF NOT EXISTS "idx_meeting_recording_schedules_due" ON "meeting_recording_schedules" ("status", "start_at")`,
      // Mỗi cuộc họp tối đa một lịch tự ghi đang chờ.
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_meeting_recording_schedules_pending" ON "meeting_recording_schedules" ("meeting_id") WHERE "status" = 'scheduled'`,
    ];
    for (const sql of indexes) await queryRunner.query(sql);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // File video không bị xoá: dọn thủ công trong thư mục ghi hình nếu cần.
    await queryRunner.query(
      `DROP TABLE IF EXISTS "meeting_recording_schedules"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "meeting_recording_events"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "meeting_recordings"`);
  }
}
