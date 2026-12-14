import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveLegacyTaskStatuses1795055400040 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) {
      throw new Error('Remove legacy task statuses in a transaction.');
    }

    // Preserve recorded work and placement timestamps while normalizing legacy rows.
    await runner.query(`
      LOCK TABLE public.tasks, public.task_assignments IN ACCESS EXCLUSIVE MODE;

      UPDATE public.task_assignments
      SET status = 'IN_PROGRESS', started_at = assigned_at
      WHERE status = 'PENDING';

      UPDATE public.tasks t
      SET status = 'IN_PROGRESS',
          started_at = GREATEST(t.created_at, (
            SELECT min(a.started_at) FROM public.task_assignments a
            WHERE a.company_id = t.company_id AND a.task_id = t.id
              AND a.unassigned_at IS NULL
          ))
      WHERE t.status = 'PENDING';

      DROP INDEX public.ix_tasks_company_due_open;
      ALTER TABLE public.tasks
        ALTER COLUMN status DROP DEFAULT,
        DROP CONSTRAINT ck_tasks_lifecycle;
      ALTER TABLE public.task_assignments
        ALTER COLUMN status DROP DEFAULT,
        DROP CONSTRAINT ck_assignments_lifecycle;

      ALTER TYPE public.work_status RENAME TO work_status_legacy;
      CREATE TYPE public.work_status AS ENUM ('IN_PROGRESS', 'COMPLETED');
      ALTER TABLE public.tasks
        ALTER COLUMN status TYPE public.work_status USING status::text::public.work_status,
        ADD CONSTRAINT ck_tasks_lifecycle CHECK (
          started_at IS NOT NULL AND
          ((status = 'COMPLETED') = (completed_at IS NOT NULL))
        );
      ALTER TABLE public.task_assignments
        ALTER COLUMN status TYPE public.work_status USING status::text::public.work_status,
        ADD CONSTRAINT ck_assignments_lifecycle CHECK (
          started_at IS NOT NULL AND
          ((status = 'COMPLETED') = (completed_at IS NOT NULL))
        );
      DROP TYPE public.work_status_legacy;
      CREATE INDEX ix_tasks_company_due_open ON public.tasks
        (company_id, due_at, id) WHERE status = 'IN_PROGRESS';

      -- Keep historical start evidence, including IDs, timestamps, source, and request keys.
      ALTER TYPE public.progress_kind RENAME VALUE 'STARTED' TO 'IN_PROGRESS';
      ALTER TABLE public.task_progress_updates
        RENAME CONSTRAINT ck_progress_start_has_no_update TO ck_progress_historical_start;
      ALTER INDEX public.uq_progress_started RENAME TO uq_progress_historical_start;
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Restoring legacy task statuses requires distinguishing normalized rows from assignments that were already in progress.',
    );
  }
}
