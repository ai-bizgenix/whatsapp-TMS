import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveOrganizationLocations1795055400028 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      LOCK TABLE public.companies, public.organization_locations, public.departments,
        public.employee_location_departments, public.tasks, public.task_assignment_history,
        public.task_progress_updates IN ACCESS EXCLUSIVE MODE;
      SET LOCAL row_security = off;

      DO $migration$
      BEGIN
        IF EXISTS (SELECT 1 FROM public.organization_locations)
          OR EXISTS (SELECT 1 FROM public.departments WHERE location_id IS NOT NULL)
          OR EXISTS (SELECT 1 FROM public.employee_location_departments WHERE location_id IS NOT NULL)
          OR EXISTS (SELECT 1 FROM public.tasks WHERE location_id IS NOT NULL)
          OR EXISTS (SELECT 1 FROM public.task_progress_updates WHERE location_id IS NOT NULL)
          OR EXISTS (SELECT 1 FROM public.task_assignment_history WHERE location_id IS NOT NULL OR location_name IS NOT NULL)
        THEN
          RAISE EXCEPTION 'Move existing location data to the company department hierarchy before removing locations';
        END IF;
      END
      $migration$;

      ALTER TABLE public.tasks DROP COLUMN location_id,
        ADD CONSTRAINT fk_tasks_department FOREIGN KEY (company_id, department_id) REFERENCES public.departments (company_id, id);
      ALTER TABLE public.task_assignment_history DROP COLUMN location_id, DROP COLUMN location_name,
        ADD CONSTRAINT fk_assignment_history_department FOREIGN KEY (company_id, department_id) REFERENCES public.departments (company_id, id);
      ALTER TABLE public.task_progress_updates DROP COLUMN location_id,
        ADD CONSTRAINT fk_progress_department FOREIGN KEY (company_id, department_id) REFERENCES public.departments (company_id, id);

      ALTER TABLE public.employee_location_departments
        DROP CONSTRAINT fk_employee_assignment_department_scope,
        DROP COLUMN assignment_scope_id;
      ALTER TABLE public.employee_location_departments DROP COLUMN location_id;
      ALTER TABLE public.employee_location_departments RENAME TO employee_departments;
      ALTER TABLE public.employee_departments
        ADD CONSTRAINT employee_departments_pkey PRIMARY KEY (company_id, employee_id, department_id),
        ADD CONSTRAINT fk_employee_department FOREIGN KEY (company_id, department_id) REFERENCES public.departments (company_id, id);
      CREATE INDEX ix_employee_department_roster ON public.employee_departments (company_id, department_id, employee_id);

      ALTER TABLE public.departments DROP COLUMN assignment_scope_id;
      ALTER TABLE public.departments DROP COLUMN location_id;
      CREATE UNIQUE INDEX uq_departments_company_name
        ON public.departments (company_id, subcategory_id, lower(btrim(name))) NULLS NOT DISTINCT;
      ALTER TABLE public.companies DROP COLUMN single_location_placement;
      DROP TABLE public.organization_locations RESTRICT;
      SET LOCAL row_security = on;
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Restore the pre-migration backup to recover the location feature.',
    );
  }
}
