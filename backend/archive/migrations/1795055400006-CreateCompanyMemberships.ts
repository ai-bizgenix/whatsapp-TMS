import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateCompanyMemberships1795055400006 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.company_memberships (
          company_id uuid NOT NULL,
          user_id uuid NOT NULL,
          role public.application_role NOT NULL,
          employee_id uuid,
          is_active boolean NOT NULL DEFAULT true,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (company_id, user_id),
          CONSTRAINT fk_memberships_company FOREIGN KEY (company_id)
            REFERENCES public.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_memberships_user_role FOREIGN KEY (user_id, role)
            REFERENCES public.users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_memberships_employee FOREIGN KEY (company_id, employee_id)
            REFERENCES public.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT ck_memberships_employee_role CHECK ((role = 'EMPLOYEE') = (employee_id IS NOT NULL))
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_memberships_employee_user
          ON public.company_memberships (user_id)
          WHERE role = 'EMPLOYEE'
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_memberships_employee_record
          ON public.company_memberships (company_id, employee_id)
          WHERE employee_id IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_memberships_user_active
          ON public.company_memberships (user_id, is_active, company_id)
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.company_memberships RESTRICT
      `,
    );
  }
}
