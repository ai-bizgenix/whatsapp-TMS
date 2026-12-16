import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTemporaryReportingResponsibilities1795055400054 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Create temporary reporting storage in a transaction.');

    await runner.query(`
      CREATE TABLE public.temporary_reporting_responsibilities (
        company_id uuid NOT NULL,
        task_id uuid NOT NULL,
        assignment_id uuid NOT NULL,
        supervisor_user_id uuid NOT NULL,
        admin_user_id uuid NOT NULL,
        collector_employee_id uuid,
        changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
        PRIMARY KEY (company_id, assignment_id),
        UNIQUE (company_id, task_id, assignment_id),
        FOREIGN KEY (company_id, task_id, assignment_id)
          REFERENCES public.task_assignments (company_id, task_id, id),
        FOREIGN KEY (company_id, supervisor_user_id)
          REFERENCES public.company_memberships (company_id, user_id),
        FOREIGN KEY (company_id, admin_user_id)
          REFERENCES public.company_memberships (company_id, user_id),
        FOREIGN KEY (company_id, collector_employee_id)
          REFERENCES public.employees (company_id, id)
      );
      CREATE INDEX ix_temporary_reporting_collector ON public.temporary_reporting_responsibilities
        (company_id, collector_employee_id, task_id) WHERE collector_employee_id IS NOT NULL;
      CREATE INDEX ix_temporary_reporting_self ON public.temporary_reporting_responsibilities
        (company_id, supervisor_user_id, task_id) WHERE collector_employee_id IS NULL;

      CREATE TABLE public.temporary_reporting_submissions (
        company_id uuid NOT NULL,
        task_id uuid NOT NULL,
        assignment_id uuid NOT NULL,
        progress_update_id uuid NOT NULL,
        submitted_by_user_id uuid NOT NULL,
        hierarchy_item_id uuid,
        supervisor_report_id uuid,
        submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (company_id, progress_update_id),
        CHECK (num_nonnulls(hierarchy_item_id, supervisor_report_id) = 1),
        FOREIGN KEY (company_id, task_id, assignment_id)
          REFERENCES public.temporary_reporting_responsibilities (company_id, task_id, assignment_id),
        FOREIGN KEY (company_id, assignment_id, progress_update_id)
          REFERENCES public.task_progress_updates (company_id, assignment_id, id),
        FOREIGN KEY (company_id, submitted_by_user_id)
          REFERENCES public.company_memberships (company_id, user_id),
        FOREIGN KEY (company_id, task_id, assignment_id, hierarchy_item_id)
          REFERENCES public.task_hierarchy_items (company_id, task_id, assignment_id, id),
        FOREIGN KEY (company_id, supervisor_report_id)
          REFERENCES public.supervisor_task_reports (company_id, id)
      );
      CREATE INDEX ix_temporary_reporting_submitted_assignment ON public.temporary_reporting_submissions
        (company_id, assignment_id, submitted_at);

      CREATE TABLE public.task_reporting_notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        task_id uuid NOT NULL,
        assignment_id uuid NOT NULL,
        revision integer NOT NULL CHECK (revision > 0),
        recipient_user_id uuid NOT NULL,
        kind text NOT NULL CHECK (kind IN ('ADDED', 'REMOVED')),
        task_title text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        read_at timestamptz,
        UNIQUE (company_id, assignment_id, revision, recipient_user_id),
        FOREIGN KEY (company_id, task_id, assignment_id)
          REFERENCES public.temporary_reporting_responsibilities (company_id, task_id, assignment_id),
        FOREIGN KEY (company_id, recipient_user_id)
          REFERENCES public.company_memberships (company_id, user_id)
      );
      CREATE INDEX ix_task_reporting_notifications_inbox ON public.task_reporting_notifications
        (recipient_user_id, company_id, created_at DESC, id DESC);

      -- Only history with matching source and recipient assignments proves a temporary forward.
      -- Direct temporary assignments and ambiguous records keep their existing behavior.
      INSERT INTO public.temporary_reporting_responsibilities
        (company_id, task_id, assignment_id, supervisor_user_id, admin_user_id, changed_at)
      SELECT DISTINCT ON (recipient.company_id, recipient.id)
        recipient.company_id, recipient.task_id, recipient.id, supervisor.user_id,
        admin.user_id, recipient.assigned_at
      FROM public.task_assignment_history h
      CROSS JOIN LATERAL jsonb_array_elements(h.new_assignees) person(entry)
      JOIN public.task_assignments recipient ON recipient.company_id = h.company_id
        AND recipient.task_id = h.task_id AND recipient.assigned_by_user_id = h.actor_user_id
        AND recipient.assignment_type = 'TEMPORARY'
        AND recipient.id::text = person.entry #>> '{forwarding,assignmentId}'
        AND recipient.temporary_employee_id::text = person.entry ->> 'temporaryEmployeeId'
      JOIN public.task_assignments source ON source.company_id = h.company_id AND source.task_id = h.task_id
        AND source.id::text = person.entry #>> '{forwarding,sourceAssignmentId}' AND source.id <> recipient.id
      JOIN public.company_memberships supervisor ON supervisor.company_id = h.company_id
        AND supervisor.user_id = h.actor_user_id AND supervisor.role = 'SUPERVISOR'
        AND supervisor.employee_id = source.employee_id
      JOIN public.company_memberships admin ON admin.company_id = h.company_id
        AND admin.user_id = source.assigned_by_user_id AND admin.role = 'ADMIN'
      WHERE h.action = 'CHANGED'
        AND h.previous_assignees @> jsonb_build_array(jsonb_build_object('id', source.employee_id))
        AND NOT (h.previous_assignees @> jsonb_build_array(jsonb_build_object('temporaryEmployeeId', recipient.temporary_employee_id)))
      ORDER BY recipient.company_id, recipient.id, h.occurred_at, h.id;

      -- A saved update or an unrelated daily receipt is insufficient. Only an event on this
      -- temporary assignment in this Supervisor's report can establish a previous submission.
      INSERT INTO public.temporary_reporting_submissions
        (company_id, task_id, assignment_id, progress_update_id, submitted_by_user_id, supervisor_report_id, submitted_at)
      SELECT r.company_id, r.task_id, r.assignment_id, evidence.id, r.supervisor_user_id,
        h.supervisor_report_id, h.occurred_at
      FROM public.temporary_reporting_responsibilities r
      JOIN public.task_hierarchy_events h ON h.company_id = r.company_id AND h.task_id = r.task_id
        AND h.assignment_id = r.assignment_id AND h.actor_user_id = r.supervisor_user_id
        AND h.actor_role = 'SUPERVISOR' AND h.event_type = 'SUPERVISOR_REPORT_SUBMITTED' AND h.item_id IS NULL
      JOIN public.supervisor_task_reports report ON report.company_id = r.company_id
        AND report.id = h.supervisor_report_id AND report.supervisor_user_id = r.supervisor_user_id
      JOIN LATERAL (
        SELECT p.id FROM public.task_progress_updates p
        WHERE p.company_id = r.company_id AND p.assignment_id = r.assignment_id
          AND p.recorded_by_user_id = r.supervisor_user_id AND p.source = 'WEB'
          AND p.kind IN ('PROGRESS', 'COMPLETED', 'INCOMPLETE') AND p.recorded_at >= r.changed_at
          AND p.recorded_at >= (report.local_date::timestamp AT TIME ZONE 'Asia/Kolkata')
          AND p.recorded_at <= h.occurred_at
        ORDER BY p.recorded_at DESC, p.id DESC LIMIT 1
      ) evidence ON true
      ORDER BY h.occurred_at, h.id
      ON CONFLICT (company_id, progress_update_id) DO NOTHING;

      REVOKE ALL ON TABLE public.temporary_reporting_responsibilities, public.temporary_reporting_submissions,
        public.task_reporting_notifications FROM PUBLIC;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Revert temporary reporting storage in a transaction.');
    await runner.query(`
      LOCK TABLE public.temporary_reporting_responsibilities, public.temporary_reporting_submissions,
        public.task_reporting_notifications IN ACCESS EXCLUSIVE MODE
    `);
    const [state]: { has_data: boolean }[] = await runner.query(`
      SELECT EXISTS (SELECT 1 FROM public.temporary_reporting_responsibilities
        WHERE collector_employee_id IS NOT NULL OR revision > 1)
        OR EXISTS (SELECT 1 FROM public.temporary_reporting_submissions)
        OR EXISTS (SELECT 1 FROM public.task_reporting_notifications) AS has_data
    `);
    if (state?.has_data !== false)
      throw new Error(
        'Preserve saved reporting responsibilities and submissions before reverting.',
      );
    await runner.query(`
      DROP TABLE public.task_reporting_notifications, public.temporary_reporting_submissions,
        public.temporary_reporting_responsibilities
    `);
  }
}
