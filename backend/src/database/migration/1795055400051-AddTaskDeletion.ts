import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTaskDeletion1795055400051 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Add task deletion storage in a transaction.');

    await runner.query(`
      ALTER TABLE public.tasks
        ADD COLUMN deleted_at timestamptz,
        ADD COLUMN deleted_by_user_id uuid,
        ADD CONSTRAINT ck_tasks_deletion CHECK ((deleted_at IS NULL) = (deleted_by_user_id IS NULL)),
        ADD CONSTRAINT fk_tasks_deleted_by FOREIGN KEY (company_id, deleted_by_user_id)
          REFERENCES public.company_memberships (company_id, user_id);

      CREATE TABLE public.task_deletion_notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        task_id uuid NOT NULL,
        recipient_user_id uuid NOT NULL,
        actor_role public.application_role NOT NULL CHECK (actor_role IN ('ADMIN', 'SUPERVISOR')),
        task_title text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        read_at timestamptz,
        UNIQUE (company_id, task_id, recipient_user_id),
        FOREIGN KEY (company_id, task_id) REFERENCES public.tasks (company_id, id),
        FOREIGN KEY (company_id, recipient_user_id) REFERENCES public.company_memberships (company_id, user_id)
      );

      CREATE INDEX ix_task_deletion_notifications_unread
        ON public.task_deletion_notifications (recipient_user_id, company_id, created_at DESC, id)
        WHERE read_at IS NULL;
      REVOKE ALL ON TABLE public.task_deletion_notifications FROM PUBLIC;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Revert task deletion storage in a transaction.');

    await runner.query(
      'LOCK TABLE public.tasks, public.task_deletion_notifications IN ACCESS EXCLUSIVE MODE',
    );
    const [state]: { has_deletions: boolean }[] = await runner.query(`
      SELECT EXISTS (SELECT 1 FROM public.tasks WHERE deleted_at IS NOT NULL)
        OR EXISTS (SELECT 1 FROM public.task_deletion_notifications) AS has_deletions
    `);
    if (state?.has_deletions !== false)
      throw new Error(
        'Preserve task deletions and notifications before reverting.',
      );

    await runner.query(`
      DROP TABLE public.task_deletion_notifications;
      ALTER TABLE public.tasks
        DROP CONSTRAINT fk_tasks_deleted_by,
        DROP CONSTRAINT ck_tasks_deletion,
        DROP COLUMN deleted_by_user_id,
        DROP COLUMN deleted_at;
    `);
  }
}
