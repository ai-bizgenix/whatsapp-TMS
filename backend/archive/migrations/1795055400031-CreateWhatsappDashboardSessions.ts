import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateWhatsappDashboardSessions1795055400031 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.whatsapp_dashboard_sessions (
        sender_key varchar(64) PRIMARY KEY CHECK (sender_key ~ '^[a-f0-9]{64}$'),
        user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
        role public.application_role NOT NULL,
        auth_version integer NOT NULL CHECK (auth_version > 0),
        version integer NOT NULL CHECK (version > 0),
        context jsonb NOT NULL CHECK (jsonb_typeof(context) = 'object'),
        offers jsonb NOT NULL CHECK (jsonb_typeof(offers) = 'array' AND jsonb_array_length(offers) <= 10),
        created_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL CHECK (expires_at > created_at)
      );
      CREATE INDEX ix_dashboard_session_expiry ON public.whatsapp_dashboard_sessions(expires_at);
      CREATE TABLE public.whatsapp_dashboard_events (
        sender_key varchar(64) NOT NULL CHECK (sender_key ~ '^[a-f0-9]{64}$'),
        event_id varchar(255) NOT NULL CHECK (btrim(event_id) <> ''),
        user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
        state varchar(16) NOT NULL CHECK (state IN ('PROCESSING','PREPARED','SENDING','SUBMITTED','FAILED','UNCERTAIN','REJECTED')),
        session_version integer,
        submitted_parts integer NOT NULL DEFAULT 0 CHECK (submitted_parts >= 0),
        last_error_code varchar(80),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (sender_key, event_id)
      );
      CREATE INDEX ix_dashboard_event_created ON public.whatsapp_dashboard_events(created_at);
    `);
    for (const table of [
      'whatsapp_dashboard_sessions',
      'whatsapp_dashboard_events',
    ]) {
      await runner.query(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY;
        CREATE POLICY dashboard_sender_scope ON public.${table}
          USING (user_id::text = current_setting('tms.user_id', true)
            AND sender_key = current_setting('tms.dashboard_sender_key', true))
          WITH CHECK (user_id::text = current_setting('tms.user_id', true)
            AND sender_key = current_setting('tms.dashboard_sender_key', true));`);
    }
  }

  async down(runner: QueryRunner): Promise<void> {
    // Only these additive dashboard tables are affected. Never run without deployment approval.
    await runner.query('DROP TABLE public.whatsapp_dashboard_events RESTRICT');
    await runner.query(
      'DROP TABLE public.whatsapp_dashboard_sessions RESTRICT',
    );
  }
}
