import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDriveTaskProgressPhotos1795055400043 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.task_progress_updates
        ADD COLUMN photo_drive_file_id text,
        ADD COLUMN photo_drive_web_view_link text,
        ADD COLUMN photo_size_bytes integer,
        ADD COLUMN photo_sha256 text,
        DROP CONSTRAINT ck_progress_web_photo,
        ADD CONSTRAINT ck_progress_web_photo CHECK (
          (
            photo_drive_file_id IS NULL
            AND photo_drive_web_view_link IS NULL
            AND photo_size_bytes IS NULL
            AND photo_sha256 IS NULL
            AND (
              (photo_bytes IS NULL AND photo_mime IS NULL)
              OR (
                photo_bytes IS NOT NULL AND photo_mime IS NOT NULL
                AND source = 'WEB'
                AND kind IN ('COMPLETED', 'INCOMPLETE')
                AND photo_mime IN ('image/jpeg', 'image/png', 'image/webp')
                AND octet_length(photo_bytes) BETWEEN 1 AND 2097152
              )
            )
          ) OR (
            photo_bytes IS NULL AND photo_mime IS NOT NULL
            AND source = 'WEB'
            AND kind IN ('PROGRESS', 'COMPLETED', 'INCOMPLETE')
            AND photo_mime IN ('image/jpeg', 'image/png', 'image/webp')
            AND photo_drive_file_id IS NOT NULL
            AND char_length(photo_drive_file_id) BETWEEN 1 AND 256
            AND photo_drive_file_id ~ '^[A-Za-z0-9_-]+$'
            AND photo_drive_web_view_link IS NOT NULL
            AND photo_drive_web_view_link ~ '^https://drive[.]google[.]com/[^[:space:]]+$'
            AND photo_size_bytes IS NOT NULL
            AND photo_size_bytes BETWEEN 1 AND 2097152
            AND photo_sha256 IS NOT NULL
            AND photo_sha256 ~ '^[0-9a-f]{64}$'
          )
        );

      CREATE UNIQUE INDEX uq_progress_photo_drive_file_id
        ON public.task_progress_updates (photo_drive_file_id)
        WHERE photo_drive_file_id IS NOT NULL;

      CREATE TABLE public.task_progress_photo_uploads (
        company_id uuid NOT NULL,
        assignment_id uuid NOT NULL,
        operation_key text NOT NULL CHECK (char_length(operation_key) BETWEEN 1 AND 160),
        client_request_key uuid,
        submission_sha256 text NOT NULL CHECK (submission_sha256 ~ '^[0-9a-f]{64}$'),
        drive_file_id text NOT NULL UNIQUE CHECK (
          char_length(drive_file_id) BETWEEN 1 AND 256 AND drive_file_id ~ '^[A-Za-z0-9_-]+$'
        ),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (company_id, assignment_id, operation_key),
        UNIQUE (company_id, assignment_id, client_request_key),
        CONSTRAINT fk_progress_photo_upload_assignment FOREIGN KEY (company_id, assignment_id)
          REFERENCES public.task_assignments (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      );

      REVOKE ALL ON TABLE public.task_progress_photo_uploads FROM PUBLIC;
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Removing Drive-backed task photo storage requires a reviewed migration that preserves photo links and unfinished uploads.',
    );
  }
}
