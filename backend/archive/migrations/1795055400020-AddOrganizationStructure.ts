import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddOrganizationStructure1795055400020 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP INDEX public.uq_memberships_team_user;
      ALTER TABLE public.users ADD COLUMN is_shared_team_account boolean NOT NULL DEFAULT false;

      ALTER TABLE public.companies ADD COLUMN business_type text
        CHECK (business_type IN ('GARMENT', 'REAL_ESTATE'));
      ALTER TABLE public.companies ADD CONSTRAINT uq_companies_business_type UNIQUE (id, business_type);

      CREATE TABLE public.organization_locations (
        id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
        company_id uuid NOT NULL,
        business_type text NOT NULL,
        name varchar(120) NOT NULL CHECK (btrim(name) <> ''),
        is_active boolean NOT NULL DEFAULT true,
        UNIQUE (company_id, id),
        FOREIGN KEY (company_id, business_type) REFERENCES public.companies (id, business_type)
      );
      CREATE UNIQUE INDEX uq_organization_location_name
        ON public.organization_locations (company_id, lower(btrim(name)));

      ALTER TABLE public.departments ADD COLUMN location_id uuid;
      ALTER TABLE public.departments ADD CONSTRAINT fk_departments_location
        FOREIGN KEY (company_id, location_id) REFERENCES public.organization_locations (company_id, id);
      ALTER TABLE public.departments ADD CONSTRAINT uq_departments_location_id UNIQUE (company_id, location_id, id);
      DROP INDEX public.uq_departments_company_name;
      CREATE UNIQUE INDEX uq_departments_company_name
        ON public.departments (company_id, lower(btrim(name))) WHERE location_id IS NULL;
      CREATE UNIQUE INDEX uq_departments_location_name
        ON public.departments (company_id, location_id, lower(btrim(name))) WHERE location_id IS NOT NULL;

      CREATE TABLE public.employee_location_departments (
        company_id uuid NOT NULL,
        employee_id uuid NOT NULL,
        location_id uuid NOT NULL,
        department_id uuid NOT NULL,
        PRIMARY KEY (company_id, employee_id, location_id),
        FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
        FOREIGN KEY (company_id, location_id, department_id) REFERENCES public.departments (company_id, location_id, id)
      );
      CREATE INDEX ix_employee_location_roster
        ON public.employee_location_departments (company_id, location_id, department_id, employee_id);
      CREATE INDEX ix_supervisor_department_lookup
        ON public.supervisor_departments (company_id, department_id, supervisor_user_id);

      ALTER TABLE public.tasks ADD COLUMN location_id uuid;
      ALTER TABLE public.tasks ADD CONSTRAINT fk_tasks_location
        FOREIGN KEY (company_id, location_id) REFERENCES public.organization_locations (company_id, id);
      CREATE INDEX ix_tasks_location ON public.tasks (company_id, location_id, id) WHERE location_id IS NOT NULL;
    `);
    for (const table of [
      'organization_locations',
      'employee_location_departments',
    ]) {
      await runner.query(`
        ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY;
        CREATE POLICY company_scope ON public.${table}
          USING (company_id::text = pg_catalog.current_setting('tms.company_id', true))
          WITH CHECK (company_id::text = pg_catalog.current_setting('tms.company_id', true));
      `);
    }
  }

  async down(): Promise<void> {
    throw new Error(
      'Reverting organization structure requires preserving location and shared membership data.',
    );
  }
}
