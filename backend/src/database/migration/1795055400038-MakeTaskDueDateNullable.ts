import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MakeTaskDueDateNullable1795055400038 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE public.tasks ALTER COLUMN due_at DROP NOT NULL',
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    // PostgreSQL rejects the constraint change if any task has no deadline.
    await runner.query(
      'ALTER TABLE public.tasks ALTER COLUMN due_at SET NOT NULL',
    );
  }
}
