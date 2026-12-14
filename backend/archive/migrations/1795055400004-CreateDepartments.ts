import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateDepartments1795055400004 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.departments (
          id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
          company_id uuid NOT NULL,
          name varchar(80) NOT NULL,
          is_active boolean NOT NULL DEFAULT true,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT fk_departments_company FOREIGN KEY (company_id)
            REFERENCES public.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT uq_departments_company_id UNIQUE (company_id, id),
          CONSTRAINT ck_departments_name CHECK (btrim(name) <> '')
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_departments_company_name
          ON public.departments (company_id, lower(btrim(name)))
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_departments_company_active_name
          ON public.departments (company_id, is_active, name, id)
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.departments RESTRICT
      `,
    );
  }
}
