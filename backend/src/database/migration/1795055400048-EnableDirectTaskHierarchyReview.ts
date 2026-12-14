import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EnableDirectTaskHierarchyReview1795055400048 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) {
      throw new Error('Enable direct task hierarchy review in a transaction.');
    }

    await runner.query(`
      ALTER TABLE public.task_hierarchy_items
        DROP CONSTRAINT ck_hierarchy_admin_handoff,
        ADD CONSTRAINT ck_hierarchy_review_route CHECK (
          stage NOT IN ('ADMIN_REVIEW', 'SUPERVISOR_REWORK') OR
          (supervisor_report_id IS NOT NULL AND supervisor_user_id IS NOT NULL) OR
          (stage = 'ADMIN_REVIEW' AND admin_user_id IS NOT NULL
            AND supervisor_report_id IS NULL AND supervisor_user_id IS NULL)
        );

      CREATE INDEX ix_task_hierarchy_direct_rejection_boundary ON public.task_hierarchy_events
        (company_id, assignment_id, occurred_at DESC, id DESC)
        WHERE event_type = 'ADMIN_REJECTED' AND stage = 'EMPLOYEE_REWORK';

      WITH verified AS (
        SELECT i.company_id, i.id, i.stage AS previous_stage, assigner.role = 'ADMIN' AS direct
        FROM public.task_hierarchy_items i
        JOIN public.task_assignments a ON a.company_id = i.company_id AND a.task_id = i.task_id
          AND a.id = i.assignment_id AND a.unassigned_at IS NULL
        JOIN public.company_memberships employee ON employee.company_id = i.company_id
          AND employee.user_id = i.employee_user_id AND employee.employee_id = a.employee_id
          AND employee.role = 'EMPLOYEE'
        JOIN public.company_memberships assigner ON assigner.company_id = a.company_id
          AND assigner.user_id = a.assigned_by_user_id
        JOIN public.employee_daily_task_submissions r ON r.company_id = a.company_id
          AND r.employee_id = a.employee_id AND r.local_date = i.local_date
          AND i.task_id = ANY(r.eligible_task_ids)
        JOIN public.task_progress_updates p ON p.company_id = a.company_id
          AND p.assignment_id = a.id AND p.id = i.progress_update_id
          AND p.source = 'WEB' AND p.recorded_by_user_id = employee.user_id
          AND p.kind IN ('PROGRESS', 'COMPLETED') AND p.note IS NOT NULL
          AND p.recorded_at >= (i.local_date::timestamp AT TIME ZONE 'Asia/Kolkata')
          AND p.recorded_at >= a.started_at AND p.recorded_at <= r.submitted_at
        WHERE i.supervisor_report_id IS NULL AND (
          (i.stage = 'WAITING' AND assigner.role = 'SUPERVISOR'
            AND i.supervisor_user_id = assigner.user_id) OR
          (i.stage IN ('WAITING', 'SUPERVISOR_REVIEW') AND assigner.role = 'ADMIN'
            AND i.admin_user_id = assigner.user_id)
        )
      ), published AS (
        UPDATE public.task_hierarchy_items i
        SET stage = CASE WHEN verified.direct THEN 'ADMIN_REVIEW' ELSE 'SUPERVISOR_REVIEW' END,
            supervisor_user_id = CASE WHEN verified.direct THEN NULL ELSE i.supervisor_user_id END,
            revision = i.revision + 1,
            updated_at = clock_timestamp()
        FROM verified
        WHERE i.company_id = verified.company_id AND i.id = verified.id
        RETURNING i.*, verified.previous_stage, verified.direct
      )
      INSERT INTO public.task_hierarchy_events (
        company_id, task_id, assignment_id, item_id, actor_user_id, actor_role, event_type,
        stage, recipient_user_id, item_revision, local_date
      )
      SELECT i.company_id, i.task_id, i.assignment_id, i.id, i.employee_user_id, 'EMPLOYEE',
        'EMPLOYEE_UPDATE_RECEIVED', i.stage,
        CASE WHEN i.direct THEN i.admin_user_id ELSE i.supervisor_user_id END, i.revision, i.local_date
      FROM published i
      WHERE i.previous_stage = 'WAITING' AND NOT EXISTS (
        SELECT 1 FROM public.task_hierarchy_events h WHERE h.company_id = i.company_id
          AND h.item_id = i.id AND h.event_type = 'EMPLOYEE_UPDATE_RECEIVED'
      );
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Reverting direct task hierarchy review requires a reviewed migration that preserves published review history.',
    );
  }
}
