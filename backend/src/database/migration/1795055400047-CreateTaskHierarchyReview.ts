import type { MigrationInterface, QueryRunner } from 'typeorm';

const reviewStages = `'WAITING', 'SUPERVISOR_REVIEW', 'ADMIN_REVIEW',
  'EMPLOYEE_REWORK', 'SUPERVISOR_REWORK', 'SUPERSEDED'`;

export class CreateTaskHierarchyReview1795055400047 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) {
      throw new Error('Create hierarchy review storage in a transaction.');
    }

    await runner.query(`
      ALTER TABLE public.task_progress_updates
        ADD CONSTRAINT uq_progress_assignment_update UNIQUE (company_id, assignment_id, id);

      CREATE TABLE public.supervisor_task_reports (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        supervisor_user_id uuid NOT NULL,
        local_date date NOT NULL,
        request_key uuid NOT NULL,
        submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (company_id, id),
        UNIQUE (company_id, supervisor_user_id, local_date),
        CONSTRAINT fk_supervisor_task_report_author FOREIGN KEY (company_id, supervisor_user_id)
          REFERENCES public.company_memberships (company_id, user_id)
      );

      CREATE TABLE public.task_hierarchy_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        task_id uuid NOT NULL,
        assignment_id uuid NOT NULL,
        employee_user_id uuid NOT NULL,
        local_date date NOT NULL,
        progress_update_id uuid NOT NULL,
        supervisor_user_id uuid,
        admin_user_id uuid,
        stage text NOT NULL DEFAULT 'WAITING' CHECK (stage IN (${reviewStages})),
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
        supervisor_report_id uuid,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (company_id, id),
        UNIQUE (company_id, task_id, assignment_id, id),
        UNIQUE (company_id, progress_update_id),
        CONSTRAINT ck_hierarchy_admin_handoff CHECK (
          stage NOT IN ('ADMIN_REVIEW', 'SUPERVISOR_REWORK') OR
          (supervisor_report_id IS NOT NULL AND supervisor_user_id IS NOT NULL)
        ),
        CONSTRAINT fk_task_hierarchy_item_assignment FOREIGN KEY (company_id, task_id, assignment_id)
          REFERENCES public.task_assignments (company_id, task_id, id),
        CONSTRAINT fk_task_hierarchy_item_progress FOREIGN KEY (company_id, assignment_id, progress_update_id)
          REFERENCES public.task_progress_updates (company_id, assignment_id, id),
        CONSTRAINT fk_task_hierarchy_item_employee FOREIGN KEY (company_id, employee_user_id)
          REFERENCES public.company_memberships (company_id, user_id),
        CONSTRAINT fk_task_hierarchy_item_supervisor FOREIGN KEY (company_id, supervisor_user_id)
          REFERENCES public.company_memberships (company_id, user_id),
        CONSTRAINT fk_task_hierarchy_item_admin FOREIGN KEY (company_id, admin_user_id)
          REFERENCES public.company_memberships (company_id, user_id),
        CONSTRAINT fk_task_hierarchy_item_report FOREIGN KEY (company_id, supervisor_report_id)
          REFERENCES public.supervisor_task_reports (company_id, id)
      );

      CREATE INDEX ix_task_hierarchy_item_assignment ON public.task_hierarchy_items
        (company_id, assignment_id, local_date DESC, created_at DESC, id DESC);
      CREATE INDEX ix_task_hierarchy_item_stage ON public.task_hierarchy_items
        (company_id, stage, local_date, supervisor_user_id, id);

      CREATE TABLE public.task_hierarchy_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        task_id uuid,
        assignment_id uuid,
        item_id uuid,
        actor_user_id uuid NOT NULL,
        actor_role public.application_role NOT NULL,
        event_type text NOT NULL CHECK (event_type IN (
          'EMPLOYEE_UPDATE_RECEIVED', 'SUPERVISOR_UPDATE', 'SUPERVISOR_REJECTED',
          'SUPERVISOR_APPROVED', 'SUPERVISOR_REPORT_SUBMITTED', 'ADMIN_REJECTED',
          'RETURNED_TO_SUPERVISOR', 'REVIEW_SUPERSEDED'
        )),
        stage text CHECK (stage IN (${reviewStages})),
        recipient_user_id uuid,
        message text CHECK (char_length(message) BETWEEN 1 AND 2000 AND message ~ '[^[:space:]]'),
        local_date date,
        occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        supervisor_report_id uuid,
        item_revision integer CHECK (item_revision > 0),
        CONSTRAINT ck_task_hierarchy_event_target CHECK (
          (task_id IS NOT NULL OR (event_type = 'SUPERVISOR_REPORT_SUBMITTED'
            AND supervisor_report_id IS NOT NULL AND assignment_id IS NULL AND item_id IS NULL))
          AND (item_id IS NULL OR assignment_id IS NOT NULL)
        ),
        CONSTRAINT ck_task_hierarchy_event_message CHECK (
          event_type NOT IN ('SUPERVISOR_UPDATE', 'SUPERVISOR_REJECTED', 'ADMIN_REJECTED')
          OR message IS NOT NULL
        ),
        CONSTRAINT ck_task_hierarchy_retained_update CHECK (
          event_type <> 'SUPERVISOR_UPDATE' OR item_id IS NOT NULL
          OR (assignment_id IS NOT NULL AND local_date IS NOT NULL)
        ),
        CONSTRAINT fk_task_hierarchy_event_task FOREIGN KEY (company_id, task_id)
          REFERENCES public.tasks (company_id, id),
        CONSTRAINT fk_task_hierarchy_event_assignment FOREIGN KEY (company_id, task_id, assignment_id)
          REFERENCES public.task_assignments (company_id, task_id, id),
        CONSTRAINT fk_task_hierarchy_event_item FOREIGN KEY (company_id, task_id, assignment_id, item_id)
          REFERENCES public.task_hierarchy_items (company_id, task_id, assignment_id, id),
        CONSTRAINT fk_task_hierarchy_event_actor FOREIGN KEY (company_id, actor_user_id)
          REFERENCES public.company_memberships (company_id, user_id),
        CONSTRAINT fk_task_hierarchy_event_recipient FOREIGN KEY (company_id, recipient_user_id)
          REFERENCES public.company_memberships (company_id, user_id),
        CONSTRAINT fk_task_hierarchy_event_report FOREIGN KEY (company_id, supervisor_report_id)
          REFERENCES public.supervisor_task_reports (company_id, id)
      );

      CREATE INDEX ix_task_hierarchy_event_timeline ON public.task_hierarchy_events
        (company_id, task_id, occurred_at DESC, id DESC);
      CREATE INDEX ix_task_hierarchy_event_item ON public.task_hierarchy_events
        (company_id, item_id, occurred_at DESC, id DESC) WHERE item_id IS NOT NULL;
      CREATE INDEX ix_task_hierarchy_retained_update ON public.task_hierarchy_events
        (company_id, assignment_id, local_date, occurred_at DESC, id DESC)
        WHERE event_type = 'SUPERVISOR_UPDATE' AND item_id IS NULL;
      CREATE INDEX ix_task_hierarchy_rejection_boundary ON public.task_hierarchy_events
        (company_id, assignment_id, occurred_at DESC, id DESC)
        WHERE event_type = 'SUPERVISOR_REJECTED';

      CREATE TABLE public.task_hierarchy_requests (
        company_id uuid NOT NULL,
        actor_user_id uuid NOT NULL,
        request_key uuid NOT NULL,
        operation text NOT NULL CHECK (operation ~ '[^[:space:]]'),
        fingerprint text NOT NULL CHECK (fingerprint ~ '[^[:space:]]'),
        response jsonb,
        PRIMARY KEY (company_id, actor_user_id, request_key),
        CONSTRAINT fk_task_hierarchy_request_actor FOREIGN KEY (company_id, actor_user_id)
          REFERENCES public.company_memberships (company_id, user_id)
      );

      CREATE FUNCTION public.reject_task_hierarchy_history_mutation()
        RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
          RAISE EXCEPTION 'Task hierarchy history is append-only.' USING ERRCODE = '42501';
        END;
        $$;
      CREATE TRIGGER task_hierarchy_events_append_only
        BEFORE UPDATE OR DELETE OR TRUNCATE ON public.task_hierarchy_events
        FOR EACH STATEMENT EXECUTE FUNCTION public.reject_task_hierarchy_history_mutation();
      CREATE TRIGGER supervisor_task_reports_append_only
        BEFORE UPDATE OR DELETE OR TRUNCATE ON public.supervisor_task_reports
        FOR EACH STATEMENT EXECUTE FUNCTION public.reject_task_hierarchy_history_mutation();
      ALTER TABLE public.task_hierarchy_events ENABLE ALWAYS TRIGGER task_hierarchy_events_append_only;
      ALTER TABLE public.supervisor_task_reports ENABLE ALWAYS TRIGGER supervisor_task_reports_append_only;

      REVOKE ALL ON FUNCTION public.reject_task_hierarchy_history_mutation() FROM PUBLIC;
      REVOKE ALL ON TABLE public.supervisor_task_reports, public.task_hierarchy_items,
        public.task_hierarchy_events, public.task_hierarchy_requests FROM PUBLIC;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) {
      throw new Error('Revert hierarchy review storage in a transaction.');
    }
    await runner.query(`
      LOCK TABLE public.supervisor_task_reports, public.task_hierarchy_items,
        public.task_hierarchy_events, public.task_hierarchy_requests IN ACCESS EXCLUSIVE MODE
    `);
    const [result] = await runner.query(`
      SELECT EXISTS (
        SELECT 1 FROM public.supervisor_task_reports
        UNION ALL SELECT 1 FROM public.task_hierarchy_items
        UNION ALL SELECT 1 FROM public.task_hierarchy_events
        UNION ALL SELECT 1 FROM public.task_hierarchy_requests
      ) AS has_history
    `);
    if (result.has_history) {
      throw new Error(
        'Removing hierarchy review storage requires a reviewed migration that preserves saved history.',
      );
    }
    await runner.query(`
      DROP TABLE public.task_hierarchy_events, public.task_hierarchy_items,
        public.supervisor_task_reports, public.task_hierarchy_requests;
      DROP FUNCTION public.reject_task_hierarchy_history_mutation();
      ALTER TABLE public.task_progress_updates DROP CONSTRAINT uq_progress_assignment_update;
    `);
  }
}
