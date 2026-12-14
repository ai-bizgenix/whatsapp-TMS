import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddWebCompletionPhotos1795055400018 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.task_progress_updates
        ADD COLUMN photo_bytes bytea,
        ADD COLUMN photo_mime text,
        ADD CONSTRAINT ck_progress_web_photo CHECK (
          (photo_bytes IS NULL AND photo_mime IS NULL)
          OR (photo_bytes IS NOT NULL AND photo_mime IS NOT NULL
            AND source = 'WEB' AND kind = 'COMPLETED'
            AND photo_mime IN ('image/jpeg', 'image/png', 'image/webp')
            AND octet_length(photo_bytes) BETWEEN 1 AND 2097152)
        )
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.task_progress_updates
        DROP CONSTRAINT ck_progress_web_photo,
        DROP COLUMN photo_mime,
        DROP COLUMN photo_bytes
    `);
  }
}
