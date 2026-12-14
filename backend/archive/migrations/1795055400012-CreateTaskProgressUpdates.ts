import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTaskProgressUpdates1795055400012 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.task_progress_updates (
          id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
          company_id uuid NOT NULL,
          assignment_id uuid NOT NULL,
          kind public.progress_kind NOT NULL,
          source public.task_origin NOT NULL,
          source_message_id uuid,
          recorded_by_user_id uuid,
          client_request_key uuid,
          note text,
          quantity_done numeric(14,3),
          occurred_at timestamptz NOT NULL,
          recorded_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT fk_progress_company FOREIGN KEY (company_id)
            REFERENCES public.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_progress_assignment FOREIGN KEY (company_id, assignment_id)
            REFERENCES public.task_assignments (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_progress_message FOREIGN KEY (company_id, source_message_id)
            REFERENCES public.whatsapp_messages (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_progress_web_actor FOREIGN KEY (company_id, recorded_by_user_id)
            REFERENCES public.company_memberships (company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT ck_progress_source CHECK (
            (source = 'WHATSAPP' AND source_message_id IS NOT NULL
              AND recorded_by_user_id IS NULL AND client_request_key IS NULL)
            OR (source = 'WEB' AND recorded_by_user_id IS NOT NULL AND source_message_id IS NULL)
          ),
          CONSTRAINT ck_progress_note CHECK (note IS NULL OR btrim(note) <> ''),
          CONSTRAINT ck_progress_quantity CHECK (quantity_done IS NULL OR (quantity_done >= 0 AND quantity_done < 'Infinity'::numeric)),
          CONSTRAINT ck_progress_requires_update CHECK (kind <> 'PROGRESS' OR note IS NOT NULL OR quantity_done IS NOT NULL),
          CONSTRAINT ck_progress_start_has_no_update CHECK (kind <> 'STARTED' OR (note IS NULL AND quantity_done IS NULL))
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_progress_source_message
          ON public.task_progress_updates (company_id, source_message_id)
          WHERE source_message_id IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_progress_web_request
          ON public.task_progress_updates (company_id, assignment_id, client_request_key)
          WHERE client_request_key IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_progress_started
          ON public.task_progress_updates (company_id, assignment_id)
          WHERE kind = 'STARTED'
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_progress_completed
          ON public.task_progress_updates (company_id, assignment_id)
          WHERE kind = 'COMPLETED'
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_progress_assignment_time
          ON public.task_progress_updates (company_id, assignment_id, occurred_at DESC, recorded_at DESC, id)
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_progress_company_cutoff
          ON public.task_progress_updates (company_id, occurred_at, recorded_at, assignment_id)
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_progress_web_actor
          ON public.task_progress_updates (company_id, recorded_by_user_id)
          WHERE recorded_by_user_id IS NOT NULL
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.task_progress_updates RESTRICT
      `,
    );
  }
}
