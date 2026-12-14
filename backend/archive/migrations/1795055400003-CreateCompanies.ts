import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateCompanies1795055400003 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.companies (
          id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
          name varchar(120) NOT NULL,
          description varchar(500),
          whatsapp_prefix varchar(32) NOT NULL,
          timezone varchar(64) NOT NULL,
          is_active boolean NOT NULL DEFAULT true,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT uq_companies_whatsapp_prefix UNIQUE (whatsapp_prefix),
          CONSTRAINT ck_companies_name CHECK (btrim(name) <> ''),
          CONSTRAINT ck_companies_whatsapp_prefix CHECK (
            whatsapp_prefix ~ '^[A-Z0-9][A-Z0-9 _-]{0,31}$'
            AND whatsapp_prefix = btrim(whatsapp_prefix)
            AND position('  ' in whatsapp_prefix) = 0
          ),
          CONSTRAINT ck_companies_timezone CHECK (timezone = 'Asia/Kolkata')
        )
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.companies RESTRICT
      `,
    );
  }
}
