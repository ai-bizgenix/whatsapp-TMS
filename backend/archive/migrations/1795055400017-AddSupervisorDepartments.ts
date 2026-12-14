import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSupervisorDepartments1795055400017 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "ALTER TYPE public.application_role ADD VALUE 'SUPERVISOR'",
    );
    // The migration runner commits all pending migrations together. Compare against
    // existing enum values or text until the new enum value is committed.
    await queryRunner.query(`
      ALTER TABLE public.company_memberships
        DROP CONSTRAINT ck_memberships_employee_role,
        ADD CONSTRAINT ck_memberships_team_role CHECK ((role <> 'ADMIN') = (employee_id IS NOT NULL)),
        ADD CONSTRAINT uq_memberships_company_user_role UNIQUE (company_id, user_id, role),
        DROP CONSTRAINT fk_memberships_user_role,
        ADD CONSTRAINT fk_memberships_user_role FOREIGN KEY (user_id, role)
          REFERENCES public.users (id, role) ON UPDATE NO ACTION ON DELETE RESTRICT DEFERRABLE
    `);
    await queryRunner.query(`
      DROP INDEX public.uq_memberships_employee_user;
      CREATE UNIQUE INDEX uq_memberships_team_user ON public.company_memberships (user_id)
        WHERE role <> 'ADMIN'
    `);
    await queryRunner.query(`
      CREATE TABLE public.supervisor_departments (
        company_id uuid NOT NULL,
        supervisor_user_id uuid NOT NULL,
        department_id uuid NOT NULL,
        role public.application_role NOT NULL,
        PRIMARY KEY (company_id, supervisor_user_id, department_id),
        CONSTRAINT ck_supervisor_department_role CHECK (role::text = 'SUPERVISOR'),
        CONSTRAINT fk_supervisor_department_membership
          FOREIGN KEY (company_id, supervisor_user_id, role)
          REFERENCES public.company_memberships (company_id, user_id, role),
        CONSTRAINT fk_supervisor_department_department
          FOREIGN KEY (company_id, department_id) REFERENCES public.departments (company_id, id)
      )
    `);
    await queryRunner.query(`
      ALTER TABLE public.supervisor_departments ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.supervisor_departments FORCE ROW LEVEL SECURITY;
      CREATE POLICY company_scope ON public.supervisor_departments
        USING (company_id::text = pg_catalog.current_setting('tms.company_id', true))
        WITH CHECK (company_id::text = pg_catalog.current_setting('tms.company_id', true))
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Removing the Supervisor role requires a migration that preserves assigned accounts and departments.',
    );
  }
}
