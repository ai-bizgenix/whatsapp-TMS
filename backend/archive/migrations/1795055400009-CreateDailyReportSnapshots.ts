import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateDailyReportSnapshots1795055400009 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.daily_report_snapshots (
          id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
          company_id uuid NOT NULL,
          report_date date NOT NULL,
          revision integer NOT NULL DEFAULT 1,
          timezone varchar(64) NOT NULL,
          window_start_at timestamptz NOT NULL,
          cutoff_at timestamptz NOT NULL,
          generated_at timestamptz NOT NULL DEFAULT now(),
          payload_version smallint NOT NULL DEFAULT 1,
          payload jsonb NOT NULL,
          CONSTRAINT fk_snapshots_company FOREIGN KEY (company_id)
            REFERENCES public.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT uq_snapshots_company_id UNIQUE (company_id, id),
          CONSTRAINT uq_snapshots_date_revision UNIQUE (company_id, report_date, revision),
          CONSTRAINT ck_snapshots_revision CHECK (revision >= 1),
          CONSTRAINT ck_snapshots_payload_version CHECK (payload_version >= 1),
          CONSTRAINT ck_snapshots_timezone CHECK (timezone = 'Asia/Kolkata'),
          CONSTRAINT ck_snapshots_timestamp_order CHECK (window_start_at < cutoff_at AND generated_at >= cutoff_at),
          CONSTRAINT ck_snapshots_payload CHECK (jsonb_typeof(payload) = 'object')
        )
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.daily_report_snapshots RESTRICT
      `,
    );
  }
}
