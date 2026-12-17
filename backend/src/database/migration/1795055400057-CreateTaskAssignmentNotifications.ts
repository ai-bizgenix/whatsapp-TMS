import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTaskAssignmentNotifications1795055400057 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Create assignment notifications in a transaction.');
    await runner.query(`
      CREATE TABLE public.task_assignment_notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        assignment_id uuid NOT NULL,
        recipient_user_id uuid NOT NULL,
        kind text NOT NULL CHECK (kind IN ('ASSIGNED', 'FORWARDED')),
        actor_name text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        read_at timestamptz,
        UNIQUE (company_id, assignment_id, recipient_user_id),
        FOREIGN KEY (company_id, assignment_id)
          REFERENCES public.task_assignments (company_id, id),
        FOREIGN KEY (company_id, recipient_user_id)
          REFERENCES public.company_memberships (company_id, user_id)
      );
      CREATE INDEX ix_task_assignment_notifications_unread
        ON public.task_assignment_notifications (recipient_user_id, created_at DESC, id DESC)
        WHERE read_at IS NULL;
      REVOKE ALL ON public.task_assignment_notifications FROM PUBLIC;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive)
      throw new Error('Revert assignment notifications in a transaction.');
    await runner.query(
      'LOCK TABLE public.task_assignment_notifications IN ACCESS EXCLUSIVE MODE',
    );
    const [state] = await runner.query(
      'SELECT EXISTS (SELECT 1 FROM public.task_assignment_notifications) AS used',
    );
    if (state?.used !== false)
      throw new Error(
        'Preserve assignment notification history before reverting.',
      );
    await runner.query('DROP TABLE public.task_assignment_notifications');
  }
}
