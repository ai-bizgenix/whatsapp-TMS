import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ConsolidateEmployeeDepartmentAssignments1795055400027 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      LOCK TABLE public.departments, public.employees, public.employee_location_departments
        IN SHARE ROW EXCLUSIVE MODE;

      DO $migration$
      BEGIN
        IF row_security_active('public.employees'::regclass)
          OR row_security_active('public.departments'::regclass)
          OR row_security_active('public.employee_location_departments'::regclass) THEN
          RAISE EXCEPTION 'Run the migration with access to all company rows';
        END IF;

        IF EXISTS (
          SELECT 1 FROM public.employees e
          WHERE e.department_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM public.employee_location_departments p
              WHERE p.company_id = e.company_id AND p.employee_id = e.id AND p.location_id IS NOT NULL
            )
            AND NOT EXISTS (
              SELECT 1 FROM public.employee_location_departments p
              WHERE p.company_id = e.company_id AND p.employee_id = e.id AND p.department_id = e.department_id
            )
        ) THEN
          RAISE EXCEPTION 'Resolve primary departments outside location rosters before migrating supervisor scope';
        END IF;
      END
      $migration$;

      INSERT INTO public.employee_location_departments (company_id, employee_id, location_id, department_id)
      SELECT e.company_id, e.id, d.location_id, d.id
      FROM public.employees e
      JOIN public.departments d ON d.company_id = e.company_id AND d.id = e.department_id
      ON CONFLICT (company_id, employee_id, assignment_scope_id, department_id) DO NOTHING;

      ALTER TABLE public.employees DROP COLUMN department_id;

      -- uq_assignments_company_task_id already indexes these same keys.
      DROP INDEX public.ix_task_assignments_history_lookup;
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Restore the pre-migration backup to recover the original primary department choices.',
    );
  }
}
