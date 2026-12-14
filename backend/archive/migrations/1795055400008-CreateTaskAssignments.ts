import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTaskAssignments1795055400008 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.task_assignments (
          id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
          company_id uuid NOT NULL,
          task_id uuid NOT NULL,
          employee_id uuid NOT NULL,
          assigned_by_user_id uuid NOT NULL,
          status public.work_status NOT NULL DEFAULT 'PENDING',
          assigned_at timestamptz NOT NULL DEFAULT now(),
          started_at timestamptz,
          completed_at timestamptz,
          unassigned_at timestamptz,
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT fk_assignments_company FOREIGN KEY (company_id)
            REFERENCES public.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_assignments_task FOREIGN KEY (company_id, task_id)
            REFERENCES public.tasks (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_assignments_employee FOREIGN KEY (company_id, employee_id)
            REFERENCES public.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_assignments_actor FOREIGN KEY (company_id, assigned_by_user_id)
            REFERENCES public.company_memberships (company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT uq_assignments_company_id UNIQUE (company_id, id),
          CONSTRAINT uq_assignments_company_task_id UNIQUE (company_id, task_id, id),
          CONSTRAINT ck_assignments_lifecycle CHECK (
            (status = 'PENDING' AND started_at IS NULL AND completed_at IS NULL)
            OR (status = 'IN_PROGRESS' AND started_at IS NOT NULL AND completed_at IS NULL)
            OR (status = 'COMPLETED' AND started_at IS NOT NULL AND completed_at IS NOT NULL)
          ),
          CONSTRAINT ck_assignments_timestamp_order CHECK (
            (started_at IS NULL OR started_at >= assigned_at)
            AND (completed_at IS NULL OR completed_at >= started_at)
            AND (unassigned_at IS NULL OR (
              unassigned_at >= assigned_at
              AND (started_at IS NULL OR unassigned_at >= started_at)
              AND (completed_at IS NULL OR unassigned_at >= completed_at)
            ))
          )
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_assignments_current_employee
          ON public.task_assignments (company_id, task_id, employee_id)
          WHERE unassigned_at IS NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_assignments_employee_work
          ON public.task_assignments (company_id, employee_id, assigned_at DESC, id)
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_assignments_actor
          ON public.task_assignments (company_id, assigned_by_user_id)
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.task_assignments RESTRICT
      `,
    );
  }
}
