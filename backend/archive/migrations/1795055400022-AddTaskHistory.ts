import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTaskHistory1795055400022 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.tasks ADD COLUMN original_assigner_user_id uuid,
        ADD CONSTRAINT fk_tasks_original_assigner FOREIGN KEY (company_id, original_assigner_user_id)
          REFERENCES public.company_memberships (company_id, user_id);

      CREATE TABLE public.task_assignment_history (
        id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
        company_id uuid NOT NULL,
        task_id uuid NOT NULL,
        action text NOT NULL CHECK (action IN ('INITIAL', 'CHANGED', 'LEGACY_ADDED', 'LEGACY_REMOVED')),
        actor_user_id uuid,
        actor_name text,
        occurred_at timestamptz NOT NULL,
        previous_assignees jsonb NOT NULL CHECK (jsonb_typeof(previous_assignees) = 'array'),
        new_assignees jsonb NOT NULL CHECK (jsonb_typeof(new_assignees) = 'array'),
        previous_department_id uuid,
        location_id uuid,
        department_id uuid,
        location_name text,
        department_name text,
        FOREIGN KEY (company_id, task_id) REFERENCES public.tasks (company_id, id),
        FOREIGN KEY (company_id, actor_user_id) REFERENCES public.company_memberships (company_id, user_id),
        FOREIGN KEY (company_id, previous_department_id) REFERENCES public.departments (company_id, id),
        FOREIGN KEY (company_id, location_id) REFERENCES public.organization_locations (company_id, id),
        FOREIGN KEY (company_id, location_id, department_id) REFERENCES public.departments (company_id, location_id, id),
        CHECK (department_id IS NULL OR location_id IS NOT NULL),
        CHECK (actor_user_id IS NOT NULL OR action = 'LEGACY_REMOVED')
      );
      CREATE INDEX ix_task_assignment_history_time ON public.task_assignment_history (company_id, task_id, occurred_at, id);
      CREATE INDEX ix_task_assignments_history_lookup ON public.task_assignments (company_id, task_id, id);
      CREATE INDEX ix_task_progress_submission ON public.task_progress_updates (company_id, assignment_id, recorded_at DESC, id DESC);
      ALTER TABLE public.task_progress_updates
        ADD COLUMN employee_name text,
        ADD COLUMN location_id uuid,
        ADD COLUMN department_id uuid,
        ADD CONSTRAINT fk_progress_location FOREIGN KEY (company_id, location_id)
          REFERENCES public.organization_locations (company_id, id),
        ADD CONSTRAINT fk_progress_location_department FOREIGN KEY (company_id, location_id, department_id)
          REFERENCES public.departments (company_id, location_id, id),
        ADD CONSTRAINT ck_progress_department_location CHECK (department_id IS NULL OR location_id IS NOT NULL);
    `);
    // The migration role must be able to see all tenants or the backfill must fail.
    await runner.query(`
      SET LOCAL row_security = off;

      WITH proven_original AS (
        SELECT a.company_id, a.task_id, (array_agg(DISTINCT a.assigned_by_user_id))[1] AS actor
        FROM public.task_assignments a
        JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
        WHERE a.assigned_at = t.created_at
        GROUP BY a.company_id, a.task_id
        HAVING count(DISTINCT a.assigned_by_user_id) = 1
      )
      UPDATE public.tasks t SET original_assigner_user_id = original.actor
      FROM proven_original original
      WHERE t.company_id = original.company_id AND t.id = original.task_id;

      INSERT INTO public.task_assignment_history
        (company_id, task_id, action, actor_user_id, occurred_at, previous_assignees, new_assignees)
      SELECT a.company_id, a.task_id, delta.action, delta.actor, delta.stamp,
        CASE WHEN delta.actor IS NULL THEN people.snapshot ELSE '[]'::jsonb END,
        CASE WHEN delta.actor IS NULL THEN '[]'::jsonb ELSE people.snapshot END
      FROM public.task_assignments a
      CROSS JOIN LATERAL (VALUES
        ('LEGACY_ADDED', a.assigned_by_user_id, a.assigned_at),
        ('LEGACY_REMOVED', NULL::uuid, a.unassigned_at)
      ) delta(action, actor, stamp)
      CROSS JOIN LATERAL (SELECT jsonb_build_array(jsonb_build_object('id', a.employee_id)) AS snapshot) people
      WHERE delta.stamp IS NOT NULL;

      SET LOCAL row_security = on;
      ALTER TABLE public.task_assignment_history ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.task_assignment_history FORCE ROW LEVEL SECURITY;
      CREATE POLICY company_read ON public.task_assignment_history FOR SELECT
        USING (company_id::text = pg_catalog.current_setting('tms.company_id', true));
      CREATE POLICY company_append ON public.task_assignment_history FOR INSERT
        WITH CHECK (company_id::text = pg_catalog.current_setting('tms.company_id', true));
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Reverting task history requires preserving recorded assignment events and snapshots.',
    );
  }
}
