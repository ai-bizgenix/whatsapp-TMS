import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateEmployees1795055400005 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.employees (
          id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
          company_id uuid NOT NULL,
          department_id uuid,
          name varchar(120) NOT NULL,
          whatsapp_number varchar(16),
          whatsapp_verified_at timestamptz,
          is_active boolean NOT NULL DEFAULT true,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT fk_employees_company FOREIGN KEY (company_id)
            REFERENCES public.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_employees_department FOREIGN KEY (company_id, department_id)
            REFERENCES public.departments (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT uq_employees_company_id UNIQUE (company_id, id),
          CONSTRAINT ck_employees_name CHECK (btrim(name) <> ''),
          CONSTRAINT ck_employees_whatsapp_number CHECK (whatsapp_number IS NULL OR whatsapp_number ~ '^[+][1-9][0-9]{1,14}$'),
          CONSTRAINT ck_employees_whatsapp_verified CHECK (whatsapp_verified_at IS NULL OR whatsapp_number IS NOT NULL)
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_employees_company_whatsapp
          ON public.employees (company_id, whatsapp_number)
          WHERE whatsapp_number IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_employees_company_active_name
          ON public.employees (company_id, is_active, name, id)
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_employees_company_department
          ON public.employees (company_id, department_id)
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.employees RESTRICT
      `,
    );
  }
}
