import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateRevokedWebSessions1795055400016 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE public.revoked_web_sessions (
        fingerprint varchar(43) PRIMARY KEY,
        expires_at timestamptz NOT NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX ix_revoked_web_sessions_expires_at
        ON public.revoked_web_sessions (expires_at)
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Rolling back web session revocation would restore access to logged-out tokens.',
    );
  }
}
