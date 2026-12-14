import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTaskComments1795055400039 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.task_comments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        task_id uuid NOT NULL,
        author_user_id uuid NOT NULL,
        content text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT fk_task_comments_task FOREIGN KEY (company_id, task_id)
          REFERENCES public.tasks(company_id, id),
        CONSTRAINT fk_task_comments_author FOREIGN KEY (company_id, author_user_id)
          REFERENCES public.company_memberships(company_id, user_id),
        CONSTRAINT ck_task_comments_content CHECK (
          char_length(content) <= 2000 AND content ~ '[^[:space:]]'
        )
      );
      CREATE INDEX ix_task_comments_task_created ON public.task_comments
        (company_id, task_id, created_at DESC, id DESC);
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Removing task comments requires a reviewed migration that preserves recorded comments.',
    );
  }
}
