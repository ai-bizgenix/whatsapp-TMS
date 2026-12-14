import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTemporaryEmployees1795055400049 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) {
      throw new Error('Create temporary employee storage in a transaction.');
    }

    await runner.query(`
      CREATE TABLE public.temporary_employees (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        department_id uuid NOT NULL,
        name varchar(120) NOT NULL,
        created_by_user_id uuid NOT NULL,
        is_active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        archived_at timestamptz,
        archived_by_user_id uuid,
        CONSTRAINT uq_temporary_employees_company_id UNIQUE (company_id, id),
        CONSTRAINT ck_temporary_employees_name CHECK (
          name ~ '^[^[:space:]]' AND name ~ '[^[:space:]]$'
        ),
        CONSTRAINT ck_temporary_employees_archive CHECK (
          (is_active AND archived_at IS NULL AND archived_by_user_id IS NULL) OR
          (NOT is_active AND archived_at IS NOT NULL AND archived_by_user_id IS NOT NULL)
        ),
        CONSTRAINT fk_temporary_employees_company FOREIGN KEY (company_id)
          REFERENCES public.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT fk_temporary_employees_department FOREIGN KEY (company_id, department_id)
          REFERENCES public.departments (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT fk_temporary_employees_creator FOREIGN KEY (company_id, created_by_user_id)
          REFERENCES public.company_memberships (company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT fk_temporary_employees_archiver FOREIGN KEY (company_id, archived_by_user_id)
          REFERENCES public.company_memberships (company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT
      );

      CREATE INDEX ix_temporary_employees_department ON public.temporary_employees
        (company_id, department_id, is_active, name, id);

      ALTER TABLE public.task_assignments
        ALTER COLUMN employee_id DROP NOT NULL,
        ADD COLUMN assignment_type text NOT NULL DEFAULT 'INTERNAL',
        ADD COLUMN temporary_employee_id uuid,
        ADD CONSTRAINT ck_assignments_assignee CHECK (
          (assignment_type = 'INTERNAL' AND employee_id IS NOT NULL AND temporary_employee_id IS NULL) OR
          (assignment_type = 'TEMPORARY' AND employee_id IS NULL AND temporary_employee_id IS NOT NULL)
        ),
        ADD CONSTRAINT fk_assignments_temporary_employee FOREIGN KEY (company_id, temporary_employee_id)
          REFERENCES public.temporary_employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

      CREATE UNIQUE INDEX uq_assignments_current_temporary_employee ON public.task_assignments
        (company_id, task_id, temporary_employee_id)
        WHERE temporary_employee_id IS NOT NULL AND unassigned_at IS NULL;

      CREATE INDEX ix_assignments_temporary_employee_work ON public.task_assignments
        (company_id, temporary_employee_id, assigned_at DESC, id)
        WHERE temporary_employee_id IS NOT NULL;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) {
      throw new Error('Revert temporary employee storage in a transaction.');
    }

    await runner.query(`
      LOCK TABLE public.temporary_employees, public.task_assignments IN ACCESS EXCLUSIVE MODE;
    `);
    const [result]: { has_temporary_data: boolean }[] = await runner.query(`
      SELECT EXISTS (SELECT 1 FROM public.temporary_employees)
        OR EXISTS (SELECT 1 FROM public.task_assignments WHERE temporary_employee_id IS NOT NULL)
        AS has_temporary_data
    `);
    if (result?.has_temporary_data !== false) {
      throw new Error(
        'Reverting temporary employee storage requires a reviewed migration that preserves saved employees and assignments.',
      );
    }

    await runner.query(`
      DROP INDEX public.ix_assignments_temporary_employee_work;
      DROP INDEX public.uq_assignments_current_temporary_employee;

      ALTER TABLE public.task_assignments
        DROP CONSTRAINT fk_assignments_temporary_employee,
        DROP CONSTRAINT ck_assignments_assignee,
        DROP COLUMN temporary_employee_id,
        DROP COLUMN assignment_type,
        ALTER COLUMN employee_id SET NOT NULL;

      DROP TABLE public.temporary_employees;
    `);
  }
}
