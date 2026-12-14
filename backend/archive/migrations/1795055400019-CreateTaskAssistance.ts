import type { MigrationInterface, QueryRunner } from 'typeorm';

const tables = [
  'assistance_conversations',
  'assistance_messages',
  'assistance_notifications',
];

export class CreateTaskAssistance1795055400019 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.assistance_conversations (
        id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
        company_id uuid NOT NULL,
        task_id uuid NOT NULL,
        requester_user_id uuid NOT NULL,
        recipient_user_id uuid NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (company_id, id),
        UNIQUE (company_id, task_id, requester_user_id, recipient_user_id),
        CHECK (requester_user_id <> recipient_user_id),
        FOREIGN KEY (company_id, task_id) REFERENCES public.tasks (company_id, id),
        FOREIGN KEY (company_id, requester_user_id) REFERENCES public.company_memberships (company_id, user_id),
        FOREIGN KEY (company_id, recipient_user_id) REFERENCES public.company_memberships (company_id, user_id)
      );
      CREATE INDEX ix_assistance_requester ON public.assistance_conversations (company_id, requester_user_id, updated_at DESC);
      CREATE INDEX ix_assistance_recipient ON public.assistance_conversations (company_id, recipient_user_id, updated_at DESC);

      CREATE TABLE public.assistance_messages (
        id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
        company_id uuid NOT NULL,
        conversation_id uuid NOT NULL,
        sender_user_id uuid NOT NULL,
        content text NOT NULL CHECK (char_length(content) <= 2000 AND btrim(content) <> ''),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (company_id, conversation_id, id),
        FOREIGN KEY (company_id, conversation_id) REFERENCES public.assistance_conversations (company_id, id),
        FOREIGN KEY (company_id, sender_user_id) REFERENCES public.company_memberships (company_id, user_id)
      );
      CREATE INDEX ix_assistance_message_history ON public.assistance_messages (company_id, conversation_id, created_at, id);

      CREATE TABLE public.assistance_notifications (
        id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
        company_id uuid NOT NULL,
        conversation_id uuid NOT NULL,
        message_id uuid NOT NULL UNIQUE,
        recipient_user_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        read_at timestamptz,
        FOREIGN KEY (company_id, conversation_id, message_id)
          REFERENCES public.assistance_messages (company_id, conversation_id, id),
        FOREIGN KEY (company_id, recipient_user_id) REFERENCES public.company_memberships (company_id, user_id)
      );
      CREATE INDEX ix_assistance_unread ON public.assistance_notifications
        (company_id, recipient_user_id, created_at DESC, id) WHERE read_at IS NULL;
      CREATE INDEX ix_assistance_conversation_unread ON public.assistance_notifications
        (company_id, recipient_user_id, conversation_id) WHERE read_at IS NULL;
    `);
    for (const table of tables) {
      await runner.query(`
        ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY;
        CREATE POLICY company_scope ON public.${table}
          USING (company_id::text = pg_catalog.current_setting('tms.company_id', true))
          WITH CHECK (company_id::text = pg_catalog.current_setting('tms.company_id', true));
      `);
    }
  }

  async down(runner: QueryRunner): Promise<void> {
    for (const table of [...tables].reverse()) {
      await runner.query(`DROP TABLE public.${table} RESTRICT`);
    }
  }
}
