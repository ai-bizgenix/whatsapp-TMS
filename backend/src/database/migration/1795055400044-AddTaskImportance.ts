import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTaskImportance1795055400044 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE public.tasks ADD COLUMN is_important boolean NOT NULL DEFAULT false',
    );
  }

  async down(): Promise<void> {
    throw new Error(
      'Removing task importance requires a reviewed migration that preserves saved Important flags.',
    );
  }
}
