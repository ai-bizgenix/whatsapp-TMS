import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AllowRepeatedTaskCompletions1795055400046 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query('DROP INDEX public.uq_progress_completed');
  }

  async down(runner: QueryRunner): Promise<void> {
    // PostgreSQL refuses to restore uniqueness if repeated events exist.
    await runner.query(
      `CREATE UNIQUE INDEX uq_progress_completed
        ON public.task_progress_updates (company_id, assignment_id)
        WHERE kind = 'COMPLETED'::public.progress_kind`,
    );
  }
}
