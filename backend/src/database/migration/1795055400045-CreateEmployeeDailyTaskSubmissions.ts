import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateEmployeeDailyTaskSubmissions1795055400045 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.employee_daily_task_submissions (
        company_id uuid NOT NULL,
        employee_id uuid NOT NULL,
        local_date date NOT NULL,
        submitted_at timestamptz NOT NULL,
        eligible_task_count integer NOT NULL,
        updated_task_count integer NOT NULL,
        eligible_task_ids uuid[] NOT NULL,
        PRIMARY KEY (company_id, employee_id, local_date),
        CONSTRAINT fk_daily_task_submission_employee FOREIGN KEY (company_id, employee_id)
          REFERENCES public.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT ck_daily_task_submission_date CHECK (local_date = (submitted_at AT TIME ZONE 'Asia/Kolkata')::date),
        CONSTRAINT ck_daily_task_submission_counts CHECK (
          eligible_task_count > 0
          AND updated_task_count = eligible_task_count
          AND cardinality(eligible_task_ids) = eligible_task_count
          AND array_position(eligible_task_ids, NULL::uuid) IS NULL
        )
      );

      REVOKE ALL ON TABLE public.employee_daily_task_submissions FROM PUBLIC;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) {
      throw new Error(
        'Revert employee daily task submissions in a transaction.',
      );
    }

    // Prevent a new receipt from being inserted between the check and the drop.
    await runner.query(
      'LOCK TABLE public.employee_daily_task_submissions IN ACCESS EXCLUSIVE MODE',
    );
    const [result] = await runner.query(
      'SELECT EXISTS (SELECT 1 FROM public.employee_daily_task_submissions) AS has_receipts',
    );
    if (result.has_receipts) {
      throw new Error(
        'Removing employee daily task submissions requires a reviewed migration that preserves saved receipts.',
      );
    }
    await runner.query('DROP TABLE public.employee_daily_task_submissions');
  }
}
