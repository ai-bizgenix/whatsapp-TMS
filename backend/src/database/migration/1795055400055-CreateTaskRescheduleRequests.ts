import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTaskRescheduleRequests1795055400055 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Create reschedule storage in a transaction.');
    await runner.query(`
      ALTER TABLE public.task_assignments ADD COLUMN rescheduled_due_at timestamptz;
      CREATE TABLE public.task_reschedule_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        task_id uuid NOT NULL,
        assignment_id uuid NOT NULL,
        requester_user_id uuid NOT NULL,
        department_id uuid,
        routing_department_ids uuid[] NOT NULL CHECK (cardinality(routing_department_ids) > 0),
        requested_date date NOT NULL,
        reason text NOT NULL CHECK (length(reason) <= 2000 AND reason ~ '[^[:space:]]'),
        create_key uuid NOT NULL,
        stage text NOT NULL DEFAULT 'PENDING_SUPERVISOR',
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
        frozen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        supervisor_user_id uuid,
        supervisor_decided_at timestamptz,
        supervisor_decision text CHECK (supervisor_decision IN ('APPROVE','REJECT')),
        supervisor_message text,
        admin_user_id uuid,
        admin_decided_at timestamptz,
        admin_decision text CHECK (admin_decision IN ('APPROVE','REJECT')),
        admin_message text,
        supervisor_replied_at timestamptz,
        approved_date date,
        released_at timestamptz,
        UNIQUE (company_id, id),
        UNIQUE (company_id, requester_user_id, create_key),
        FOREIGN KEY (company_id, task_id, assignment_id) REFERENCES public.task_assignments (company_id, task_id, id),
        FOREIGN KEY (company_id, department_id) REFERENCES public.departments (company_id, id),
        FOREIGN KEY (company_id, requester_user_id) REFERENCES public.company_memberships (company_id, user_id),
        FOREIGN KEY (company_id, supervisor_user_id) REFERENCES public.company_memberships (company_id, user_id),
        FOREIGN KEY (company_id, admin_user_id) REFERENCES public.company_memberships (company_id, user_id),
        CHECK (released_at IS NULL OR released_at >= frozen_at),
        CHECK (stage IN ('PENDING_SUPERVISOR','PENDING_ADMIN','AWAITING_SUPERVISOR_REPLY','APPROVED_FROZEN',
          'REACTIVATED','SUPERVISOR_REJECTED','RETURNED_TO_EMPLOYEE','CANCELLED')),
        CHECK ((released_at IS NOT NULL) = (stage IN ('REACTIVATED','SUPERVISOR_REJECTED','RETURNED_TO_EMPLOYEE','CANCELLED'))),
        CHECK ((admin_decision IS NOT DISTINCT FROM 'APPROVE') = (approved_date IS NOT NULL)),
        CHECK (approved_date IS NULL OR approved_date = requested_date),
        CHECK (num_nonnulls(supervisor_user_id, supervisor_decided_at, supervisor_decision) IN (0,3)),
        CHECK (num_nonnulls(admin_user_id, admin_decided_at, admin_decision) IN (0,3)),
        CHECK (admin_decision IS NULL OR supervisor_decision IS NOT DISTINCT FROM 'APPROVE'),
        CHECK (admin_decision IS DISTINCT FROM 'REJECT' OR NULLIF(btrim(admin_message),'') IS NOT NULL),
        CHECK (stage <> 'PENDING_SUPERVISOR' OR (supervisor_decision IS NULL AND admin_decision IS NULL)),
        CHECK (stage <> 'PENDING_ADMIN' OR (supervisor_decision IS NOT DISTINCT FROM 'APPROVE' AND admin_decision IS NULL)),
        CHECK (stage <> 'SUPERVISOR_REJECTED' OR supervisor_decision IS NOT DISTINCT FROM 'REJECT'),
        CHECK (stage NOT IN ('AWAITING_SUPERVISOR_REPLY','RETURNED_TO_EMPLOYEE') OR admin_decision IS NOT DISTINCT FROM 'REJECT'),
        CHECK ((supervisor_replied_at IS NOT NULL) = (stage = 'RETURNED_TO_EMPLOYEE')),
        CHECK (stage NOT IN ('REACTIVATED','APPROVED_FROZEN') OR approved_date IS NOT NULL),
        CHECK (stage NOT IN ('SUPERVISOR_REJECTED','RETURNED_TO_EMPLOYEE') OR NULLIF(btrim(supervisor_message),'') IS NOT NULL)
      );
      CREATE UNIQUE INDEX uq_task_reschedule_open ON public.task_reschedule_requests (company_id, assignment_id)
        WHERE released_at IS NULL;
      CREATE INDEX ix_task_reschedule_due ON public.task_reschedule_requests (approved_date, company_id, task_id)
        WHERE stage = 'APPROVED_FROZEN';
      CREATE INDEX ix_task_reschedule_interval ON public.task_reschedule_requests (company_id, assignment_id, frozen_at);
      CREATE INDEX ix_task_reschedule_list ON public.task_reschedule_requests (company_id, frozen_at DESC, id);

      -- The decision receipt doubles as its durable, recipient-addressed inbox entry.
      CREATE TABLE public.task_reschedule_decisions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        request_id uuid NOT NULL,
        actor_user_id uuid NOT NULL,
        decision_key uuid NOT NULL,
        prior_revision integer NOT NULL CHECK (prior_revision > 0),
        action text NOT NULL CHECK (action IN ('APPROVE','REJECT','REPLY')),
        message text,
        notice_kind text CHECK (notice_kind IN ('ADMIN_RETURN','SUPERVISOR_MESSAGE')),
        recipient_user_id uuid,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        read_at timestamptz,
        UNIQUE (company_id, actor_user_id, decision_key),
        UNIQUE (company_id, request_id, prior_revision),
        FOREIGN KEY (company_id, request_id) REFERENCES public.task_reschedule_requests (company_id, id),
        FOREIGN KEY (company_id, actor_user_id) REFERENCES public.company_memberships (company_id, user_id),
        FOREIGN KEY (company_id, recipient_user_id) REFERENCES public.company_memberships (company_id, user_id),
        CHECK ((recipient_user_id IS NULL) = (notice_kind IS NULL)),
        CHECK ((action = 'APPROVE') = (notice_kind IS NULL)),
        CHECK (action <> 'REPLY' OR notice_kind IS NOT DISTINCT FROM 'SUPERVISOR_MESSAGE'),
        CHECK (read_at IS NULL OR recipient_user_id IS NOT NULL),
        CHECK ((action = 'APPROVE' AND message IS NULL) OR
          (action <> 'APPROVE' AND message IS NOT NULL AND length(btrim(message)) BETWEEN 1 AND 2000))
      );
      CREATE INDEX ix_task_reschedule_inbox ON public.task_reschedule_decisions
        (recipient_user_id, company_id, created_at DESC, id) WHERE recipient_user_id IS NOT NULL;
      REVOKE ALL ON TABLE public.task_reschedule_requests, public.task_reschedule_decisions FROM PUBLIC;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Revert reschedule storage in a transaction.');
    await runner.query(`LOCK TABLE public.task_assignments, public.task_reschedule_requests,
      public.task_reschedule_decisions IN ACCESS EXCLUSIVE MODE`);
    const [state] =
      await runner.query(`SELECT EXISTS (SELECT 1 FROM public.task_reschedule_requests)
      OR EXISTS (SELECT 1 FROM public.task_assignments WHERE rescheduled_due_at IS NOT NULL) AS used`);
    if (state?.used !== false)
      throw new Error(
        'Preserve reschedule history and assignment deadlines before reverting.',
      );
    await runner.query(`DROP TABLE public.task_reschedule_decisions, public.task_reschedule_requests;
      ALTER TABLE public.task_assignments DROP COLUMN rescheduled_due_at`);
  }
}
