import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ExpandTaskRecurrenceMonthDays1795055400053 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Expand repeat task month days in a transaction.');

    await runner.query(`
      ALTER TABLE public.task_recurrences
        DROP CONSTRAINT ck_task_recurrence_frequency;
      ALTER TABLE public.task_recurrences
        ALTER COLUMN month_day TYPE smallint[]
        USING CASE WHEN month_day IS NULL THEN '{}'::smallint[] ELSE ARRAY[month_day] END;
      ALTER TABLE public.task_recurrences RENAME COLUMN month_day TO month_days;
      ALTER TABLE public.task_recurrences
        ALTER COLUMN month_days SET NOT NULL,
        ALTER COLUMN month_days SET DEFAULT '{}',
        ADD CONSTRAINT ck_task_recurrence_frequency CHECK (
          (frequency = 'DAILY' AND cardinality(weekdays) = 0
            AND cardinality(month_days) = 0 AND missing_date_policy IS NULL)
          OR (frequency = 'WEEKLY' AND cardinality(weekdays) BETWEEN 1 AND 7
            AND weekdays <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]
            AND array_position(weekdays, NULL) IS NULL
            AND cardinality(month_days) = 0 AND missing_date_policy IS NULL)
          OR (frequency = 'MONTHLY' AND cardinality(weekdays) = 0
            AND cardinality(month_days) BETWEEN 1 AND 31
            AND array_ndims(month_days) = 1 AND array_lower(month_days, 1) = 1
            AND array_position(month_days, NULL) IS NULL
            AND month_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
              17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]::smallint[]
            AND (NOT (month_days && ARRAY[29, 30, 31]::smallint[]) OR missing_date_policy IS NOT NULL)
            AND (missing_date_policy IS NULL OR missing_date_policy IN ('LAST_DAY', 'SKIP')))
        );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Revert repeat task month days in a transaction.');

    await runner.query(
      'LOCK TABLE public.task_recurrences IN ACCESS EXCLUSIVE MODE',
    );
    const [state]: { has_multiple_month_days: boolean }[] = await runner.query(`
      SELECT EXISTS (
        SELECT 1 FROM public.task_recurrences WHERE cardinality(month_days) > 1
      ) AS has_multiple_month_days
    `);
    if (state?.has_multiple_month_days !== false)
      throw new Error(
        'Preserve monthly repeat schedules with multiple days before reverting.',
      );

    await runner.query(`
      ALTER TABLE public.task_recurrences
        DROP CONSTRAINT ck_task_recurrence_frequency,
        ALTER COLUMN month_days DROP DEFAULT,
        ALTER COLUMN month_days DROP NOT NULL;
      ALTER TABLE public.task_recurrences
        ALTER COLUMN month_days TYPE smallint USING month_days[1];
      ALTER TABLE public.task_recurrences RENAME COLUMN month_days TO month_day;
      ALTER TABLE public.task_recurrences
        ADD CONSTRAINT ck_task_recurrence_frequency CHECK (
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
        );
    `);
  }
}
