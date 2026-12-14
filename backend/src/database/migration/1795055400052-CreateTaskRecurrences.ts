import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTaskRecurrences1795055400052 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Create repeat task storage in a transaction.');

    await runner.query(`
      CREATE TABLE public.task_recurrences (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL REFERENCES public.companies (id),
        created_by_user_id uuid NOT NULL,
        request_id uuid,
        title varchar(255) NOT NULL CHECK (btrim(title) <> ''),
        description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 10000),
        department_id uuid,
        shop_id uuid,
        assigned_employee_ids uuid[] NOT NULL,
        temporary_employee_ids uuid[] NOT NULL,
        target_quantity numeric(14,3),
        quantity_unit varchar(32),
        is_important boolean NOT NULL DEFAULT false,
        frequency varchar(7) NOT NULL,
        weekdays smallint[] NOT NULL DEFAULT '{}',
        month_day smallint,
        missing_date_policy varchar(8),
        start_date date NOT NULL,
        end_date date,
        due_after_days integer,
        due_time time,
        is_active boolean NOT NULL DEFAULT true,
        next_execution_date date,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (company_id, id),
        FOREIGN KEY (company_id, created_by_user_id)
          REFERENCES public.company_memberships (company_id, user_id),
        FOREIGN KEY (company_id, department_id) REFERENCES public.departments (company_id, id),
        FOREIGN KEY (company_id, shop_id) REFERENCES public.subcategories (company_id, id),
        CONSTRAINT ck_task_recurrence_roster CHECK (
          cardinality(assigned_employee_ids) + cardinality(temporary_employee_ids) BETWEEN 1 AND 100
          AND array_position(assigned_employee_ids, NULL) IS NULL
          AND array_position(temporary_employee_ids, NULL) IS NULL
          AND (cardinality(temporary_employee_ids) = 0 OR department_id IS NOT NULL)
        ),
        CONSTRAINT ck_task_recurrence_quantity CHECK (
          (target_quantity IS NULL AND quantity_unit IS NULL) OR (
            target_quantity > 0 AND target_quantity < 'Infinity'::numeric
            AND target_quantity IS NOT NULL AND quantity_unit IS NOT NULL AND btrim(quantity_unit) <> ''
          )
        ),
        CONSTRAINT ck_task_recurrence_frequency CHECK (
          (frequency = 'DAILY' AND cardinality(weekdays) = 0
            AND month_day IS NULL AND missing_date_policy IS NULL)
          OR (frequency = 'WEEKLY' AND cardinality(weekdays) BETWEEN 1 AND 7
            AND weekdays <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]
            AND array_position(weekdays, NULL) IS NULL
            AND month_day IS NULL AND missing_date_policy IS NULL)
          OR (frequency = 'MONTHLY' AND cardinality(weekdays) = 0
            AND month_day IS NOT NULL AND month_day BETWEEN 1 AND 31
            AND (month_day < 29 OR missing_date_policy IS NOT NULL)
            AND (missing_date_policy IS NULL OR missing_date_policy IN ('LAST_DAY', 'SKIP')))
        ),
        CONSTRAINT ck_task_recurrence_dates CHECK (
          start_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
          AND (end_date IS NULL OR end_date BETWEEN start_date AND DATE '9999-12-31')
          AND (next_execution_date IS NULL OR
            next_execution_date BETWEEN start_date AND COALESCE(end_date, DATE '9999-12-31'))
        ),
        CONSTRAINT ck_task_recurrence_deadline CHECK (
          (due_after_days IS NULL AND due_time IS NULL) OR (
            due_after_days IS NOT NULL
            AND due_after_days BETWEEN 0 AND
              DATE '9999-12-31' - GREATEST(COALESCE(end_date, start_date), COALESCE(next_execution_date, start_date))
            AND (due_time IS NULL OR (due_time < TIME '24:00' AND EXTRACT(SECOND FROM due_time) = 0))
          )
        )
      );

      CREATE UNIQUE INDEX uq_task_recurrences_request
        ON public.task_recurrences (company_id, created_by_user_id, request_id)
        WHERE request_id IS NOT NULL;
      CREATE INDEX ix_task_recurrences_due
        ON public.task_recurrences (next_execution_date, id)
        WHERE is_active AND next_execution_date IS NOT NULL;
      CREATE INDEX ix_task_recurrences_company_created
        ON public.task_recurrences (company_id, created_at DESC, id);

      CREATE TABLE public.task_recurrence_executions (
        company_id uuid NOT NULL,
        recurrence_id uuid NOT NULL,
        scheduled_date date NOT NULL,
        task_id uuid NOT NULL,
        generated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (company_id, recurrence_id, scheduled_date),
        UNIQUE (company_id, task_id),
        FOREIGN KEY (company_id, recurrence_id) REFERENCES public.task_recurrences (company_id, id),
        FOREIGN KEY (company_id, task_id) REFERENCES public.tasks (company_id, id)
      );

      REVOKE ALL ON TABLE public.task_recurrences, public.task_recurrence_executions FROM PUBLIC;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Revert repeat task storage in a transaction.');

    await runner.query(
      'LOCK TABLE public.task_recurrences, public.task_recurrence_executions IN ACCESS EXCLUSIVE MODE',
    );
    const [state]: { has_recurrences: boolean }[] = await runner.query(`
      SELECT EXISTS (SELECT 1 FROM public.task_recurrences)
        OR EXISTS (SELECT 1 FROM public.task_recurrence_executions) AS has_recurrences
    `);
    if (state?.has_recurrences !== false)
      throw new Error(
        'Preserve repeat tasks and execution history before reverting.',
      );

    await runner.query(`
      DROP TABLE public.task_recurrence_executions;
      DROP TABLE public.task_recurrences;
    `);
  }
}
