import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTasks1795055400007 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.tasks (
          id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
          company_id uuid NOT NULL,
          created_by_user_id uuid NOT NULL,
          origin public.task_origin NOT NULL,
          origin_message_id uuid,
          create_request_key uuid,
          title varchar(255) NOT NULL,
          description text NOT NULL DEFAULT '',
          target_quantity numeric(14,3),
          quantity_unit varchar(32),
          due_at timestamptz NOT NULL,
          status public.work_status NOT NULL DEFAULT 'PENDING',
          started_at timestamptz,
          completed_at timestamptz,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT fk_tasks_company FOREIGN KEY (company_id)
            REFERENCES public.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_tasks_creator FOREIGN KEY (company_id, created_by_user_id)
            REFERENCES public.company_memberships (company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT uq_tasks_company_id UNIQUE (company_id, id),
          CONSTRAINT ck_tasks_title CHECK (btrim(title) <> ''),
          CONSTRAINT ck_tasks_quantity CHECK (
            (target_quantity IS NULL AND quantity_unit IS NULL)
            OR (target_quantity IS NOT NULL AND quantity_unit IS NOT NULL
              AND target_quantity > 0 AND target_quantity < 'Infinity'::numeric AND btrim(quantity_unit) <> '')
          ),
          CONSTRAINT ck_tasks_origin CHECK (
            (origin = 'WHATSAPP' AND origin_message_id IS NOT NULL AND create_request_key IS NULL)
            OR (origin = 'WEB' AND origin_message_id IS NULL)
          ),
          CONSTRAINT ck_tasks_lifecycle CHECK (
            (status = 'PENDING' AND started_at IS NULL AND completed_at IS NULL)
            OR (status = 'IN_PROGRESS' AND started_at IS NOT NULL AND completed_at IS NULL)
            OR (status = 'COMPLETED' AND started_at IS NOT NULL AND completed_at IS NOT NULL)
          ),
          CONSTRAINT ck_tasks_timestamp_order CHECK ((started_at IS NULL OR started_at >= created_at)
            AND (completed_at IS NULL OR completed_at >= started_at))
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_tasks_origin_message
          ON public.tasks (company_id, origin_message_id)
          WHERE origin_message_id IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_tasks_web_request
          ON public.tasks (company_id, created_by_user_id, create_request_key)
          WHERE create_request_key IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_tasks_company_due_open
          ON public.tasks (company_id, due_at, id)
          WHERE status IN ('PENDING', 'IN_PROGRESS')
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_tasks_company_created
          ON public.tasks (company_id, created_at DESC, id)
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_tasks_company_creator
          ON public.tasks (company_id, created_by_user_id, created_at DESC, id)
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.tasks RESTRICT
      `,
    );
  }
}
