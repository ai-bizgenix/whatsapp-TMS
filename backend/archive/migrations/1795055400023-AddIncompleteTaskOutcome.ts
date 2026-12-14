import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddIncompleteTaskOutcome1795055400023 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      "ALTER TYPE public.progress_kind ADD VALUE IF NOT EXISTS 'INCOMPLETE'",
    );
    // Compare the kind as text so the enum can be extended in the same migration transaction.
    await runner.query(`
      ALTER TABLE public.task_progress_updates
        ADD COLUMN incomplete_reason text,
        ADD CONSTRAINT ck_progress_incomplete_reason CHECK (
          CASE WHEN kind::text = 'INCOMPLETE' THEN
            source = 'WEB' AND incomplete_reason IS NOT NULL
            AND char_length(incomplete_reason) BETWEEN 3 AND 2000
            AND incomplete_reason ~ '[^[:space:]]'
          ELSE incomplete_reason IS NULL END
        ),
        DROP CONSTRAINT ck_progress_web_photo,
        ADD CONSTRAINT ck_progress_web_photo CHECK (
          (photo_bytes IS NULL AND photo_mime IS NULL)
          OR (photo_bytes IS NOT NULL AND photo_mime IS NOT NULL
            AND source = 'WEB' AND kind::text IN ('COMPLETED', 'INCOMPLETE')
            AND photo_mime IN ('image/jpeg', 'image/png', 'image/webp')
            AND octet_length(photo_bytes) BETWEEN 1 AND 2097152)
        );
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Reverting incomplete outcomes requires preserving historical reasons and photos and rebuilding the progress enum.',
    );
  }
}
