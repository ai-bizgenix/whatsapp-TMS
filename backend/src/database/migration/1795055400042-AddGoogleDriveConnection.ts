import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGoogleDriveConnection1795055400042 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.google_drive_connection (
        id boolean PRIMARY KEY DEFAULT true CHECK (id),
        folder_id text CHECK (char_length(folder_id) BETWEEN 1 AND 512),
        folder_ready boolean NOT NULL DEFAULT false CHECK (NOT folder_ready OR folder_id IS NOT NULL),
        google_account_id text CHECK (char_length(google_account_id) BETWEEN 1 AND 512),
        refresh_token_ciphertext text CHECK (char_length(refresh_token_ciphertext) BETWEEN 1 AND 8192),
        oauth_attempt_id uuid,
        oauth_state_hash text CHECK (oauth_state_hash ~ '^[0-9a-f]{64}$'),
        oauth_session_ciphertext text CHECK (char_length(oauth_session_ciphertext) BETWEEN 1 AND 8192),
        oauth_state_expires_at timestamptz,
        CONSTRAINT ck_google_drive_credentials CHECK (
          google_account_id IS NOT NULL
          OR (refresh_token_ciphertext IS NULL AND folder_id IS NULL)
        ),
        CONSTRAINT ck_google_drive_oauth_state CHECK (
          (oauth_state_hash IS NULL) = (oauth_session_ciphertext IS NULL)
          AND (oauth_state_hash IS NULL) = (oauth_state_expires_at IS NULL)
          AND (oauth_state_hash IS NULL OR oauth_attempt_id IS NOT NULL)
        )
      );

      REVOKE ALL ON TABLE public.google_drive_connection FROM PUBLIC;
      INSERT INTO public.google_drive_connection (id) VALUES (true);
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Removing the Google Drive connection requires a reviewed migration that preserves its credentials.',
    );
  }
}
