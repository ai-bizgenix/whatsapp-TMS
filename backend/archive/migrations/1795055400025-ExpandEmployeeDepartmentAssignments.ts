import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ExpandEmployeeDepartmentAssignments1795055400025 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.departments ADD COLUMN assignment_scope_id uuid
        GENERATED ALWAYS AS (COALESCE(location_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED;
      ALTER TABLE public.departments ADD CONSTRAINT uq_departments_assignment_scope
        UNIQUE (company_id, assignment_scope_id, id);

      ALTER TABLE public.employee_location_departments
        DROP CONSTRAINT employee_location_departments_pkey,
        ALTER COLUMN location_id DROP NOT NULL,
        ADD COLUMN assignment_scope_id uuid
          GENERATED ALWAYS AS (COALESCE(location_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED;
      ALTER TABLE public.employee_location_departments
        ADD CONSTRAINT employee_location_departments_pkey
          PRIMARY KEY (company_id, employee_id, assignment_scope_id, department_id),
        ADD CONSTRAINT fk_employee_assignment_department_scope
          FOREIGN KEY (company_id, assignment_scope_id, department_id)
          REFERENCES public.departments (company_id, assignment_scope_id, id),
        ADD CONSTRAINT ck_employee_assignment_location_not_nil
          CHECK (location_id IS NULL OR location_id <> '00000000-0000-0000-0000-000000000000'::uuid);
      ALTER TABLE public.organization_locations ADD CONSTRAINT ck_organization_location_id_not_nil
        CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid);
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Reverting requires preserving company-wide and additional department assignments.',
    );
  }
}
