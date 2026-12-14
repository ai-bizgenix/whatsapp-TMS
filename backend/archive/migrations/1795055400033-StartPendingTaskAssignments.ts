import type { MigrationInterface, QueryRunner } from 'typeorm';

export class StartPendingTaskAssignments1795055400033 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DO $migration$
      BEGIN
        IF pg_catalog.row_security_active('public.tasks'::regclass)
          OR pg_catalog.row_security_active('public.task_assignments'::regclass) THEN
          RAISE EXCEPTION 'Run the assignment start backfill with access to all company rows';
        END IF;
      END;
      $migration$;

      -- Match the application's task-before-assignment lock order. Plain reads can continue.
      LOCK TABLE public.tasks, public.task_assignments IN EXCLUSIVE MODE;
    `);

    // assigned_at is NOT NULL in the supported schema. Use the statement
    // timestamp if a legacy installation allows a null assignment time.
    // The parent update sees the original assignment snapshot plus started's returned rows.
    // Keep the parent's updated_at for historical department report cutoffs.
    await runner.query(`
      WITH started AS (
        UPDATE public.task_assignments
        SET status = 'IN_PROGRESS',
            started_at = COALESCE(assigned_at, statement_timestamp()),
            updated_at = statement_timestamp()
        WHERE status = 'PENDING' AND unassigned_at IS NULL
        RETURNING company_id, task_id, started_at
      ), affected AS (
        SELECT company_id, task_id, min(started_at) AS started_at
        FROM started
        GROUP BY company_id, task_id
      )
      UPDATE public.tasks t
      SET status = 'IN_PROGRESS',
          started_at = GREATEST(t.created_at, LEAST(a.started_at, (
            SELECT min(existing.started_at)
            FROM public.task_assignments existing
            WHERE existing.company_id = t.company_id AND existing.task_id = t.id
              AND existing.unassigned_at IS NULL
          )))
      FROM affected a
      WHERE t.company_id = a.company_id AND t.id = a.task_id AND t.status = 'PENDING';
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Reverting automatic assignment starts could overwrite legitimate work recorded after the backfill. Recover using a reviewed backup or targeted repair.',
    );
  }
}
