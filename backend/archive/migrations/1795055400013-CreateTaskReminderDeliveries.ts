import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTaskReminderDeliveries1795055400013 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.task_reminder_deliveries (
          id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
          company_id uuid NOT NULL,
          assignment_id uuid NOT NULL,
          reminder_type public.reminder_kind NOT NULL DEFAULT 'DAILY_1700',
          local_date date NOT NULL,
          scheduled_at timestamptz NOT NULL,
          timezone varchar(64) NOT NULL,
          message_id uuid NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT fk_reminders_company FOREIGN KEY (company_id)
            REFERENCES public.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_reminders_assignment FOREIGN KEY (company_id, assignment_id)
            REFERENCES public.task_assignments (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_reminders_message FOREIGN KEY (company_id, message_id)
            REFERENCES public.whatsapp_messages (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT uq_reminders_reservation UNIQUE (company_id, assignment_id, reminder_type, local_date),
          CONSTRAINT uq_reminders_message UNIQUE (company_id, message_id),
          CONSTRAINT ck_reminders_timezone CHECK (timezone = 'Asia/Kolkata')
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_reminders_company_date
          ON public.task_reminder_deliveries (company_id, local_date DESC, scheduled_at DESC, id)
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.task_reminder_deliveries RESTRICT
      `,
    );
  }
}
