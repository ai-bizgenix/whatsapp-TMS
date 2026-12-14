import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateWhatsappMessages1795055400010 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        CREATE TABLE public.whatsapp_messages (
          id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
          company_id uuid NOT NULL,
          provider_channel_id varchar(128) NOT NULL,
          direction public.wa_direction NOT NULL,
          kind public.wa_kind NOT NULL,
          state public.wa_state NOT NULL,
          provider_message_id varchar(255),
          inbound_event_key varchar(255),
          outbound_intent_key varchar(255),
          peer_number varchar(16),
          employee_id uuid,
          owner_user_id uuid,
          task_id uuid,
          assignment_id uuid,
          report_snapshot_id uuid,
          related_message_id uuid,
          start_token_hash bytea,
          start_token_expires_at timestamptz,
          content jsonb NOT NULL DEFAULT '{}'::jsonb,
          delivery_status public.wa_delivery_status,
          delivery_status_at timestamptz,
          provider_occurred_at timestamptz,
          available_at timestamptz NOT NULL DEFAULT now(),
          attempt_count integer NOT NULL DEFAULT 0,
          lease_token uuid,
          lease_until timestamptz,
          last_error_code varchar(80),
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT fk_wa_company FOREIGN KEY (company_id)
            REFERENCES public.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_wa_employee FOREIGN KEY (company_id, employee_id)
            REFERENCES public.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_wa_owner FOREIGN KEY (company_id, owner_user_id)
            REFERENCES public.company_memberships (company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_wa_task FOREIGN KEY (company_id, task_id)
            REFERENCES public.tasks (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_wa_assignment FOREIGN KEY (company_id, task_id, assignment_id)
            REFERENCES public.task_assignments (company_id, task_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_wa_snapshot FOREIGN KEY (company_id, report_snapshot_id)
            REFERENCES public.daily_report_snapshots (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT fk_wa_related_message FOREIGN KEY (company_id, related_message_id)
            REFERENCES public.whatsapp_messages (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          CONSTRAINT uq_wa_company_id UNIQUE (company_id, id),
          CONSTRAINT ck_wa_provider_channel CHECK (btrim(provider_channel_id) <> ''),
          CONSTRAINT ck_wa_direction_kind_state_keys CHECK (
            (direction = 'INBOUND'
              AND kind IN ('INBOUND_MESSAGE', 'INBOUND_ACTION', 'STATUS_CALLBACK')
              AND state IN ('RECEIVED', 'PROCESSING', 'PROCESSED', 'REJECTED')
              AND inbound_event_key IS NOT NULL AND btrim(inbound_event_key) <> ''
              AND outbound_intent_key IS NULL)
            OR (direction = 'OUTBOUND'
              AND kind IN ('TASK_START_PROMPT', 'TASK_REMINDER', 'DAILY_REPORT', 'REPLY')
              AND state IN ('QUEUED', 'SENDING', 'SUBMITTED', 'FAILED', 'UNCERTAIN', 'SUPPRESSED')
              AND outbound_intent_key IS NOT NULL AND btrim(outbound_intent_key) <> ''
              AND inbound_event_key IS NULL)
          ),
          CONSTRAINT ck_wa_submitted_provider_id CHECK (state <> 'SUBMITTED' OR (provider_message_id IS NOT NULL AND btrim(provider_message_id) <> '')),
          CONSTRAINT ck_wa_peer_number CHECK (
            (peer_number IS NULL AND kind = 'STATUS_CALLBACK')
            OR (peer_number IS NOT NULL AND peer_number ~ '^[+][1-9][0-9]{1,14}$')
          ),
          CONSTRAINT ck_wa_one_participant CHECK (employee_id IS NULL OR owner_user_id IS NULL),
          CONSTRAINT ck_wa_assignment_task CHECK (assignment_id IS NULL OR task_id IS NOT NULL),
          CONSTRAINT ck_wa_task_message_recipient CHECK (kind NOT IN ('TASK_START_PROMPT', 'TASK_REMINDER') OR (assignment_id IS NOT NULL AND employee_id IS NOT NULL)),
          CONSTRAINT ck_wa_start_token CHECK (
            (kind = 'TASK_START_PROMPT'
              AND start_token_hash IS NOT NULL AND octet_length(start_token_hash) = 32
              AND start_token_expires_at IS NOT NULL AND start_token_expires_at > created_at)
            OR (kind <> 'TASK_START_PROMPT' AND start_token_hash IS NULL AND start_token_expires_at IS NULL)
          ),
          CONSTRAINT ck_wa_report_link CHECK (
            (kind = 'DAILY_REPORT' AND report_snapshot_id IS NOT NULL
              AND owner_user_id IS NOT NULL AND task_id IS NULL AND assignment_id IS NULL)
            OR (kind <> 'DAILY_REPORT' AND report_snapshot_id IS NULL)
          ),
          CONSTRAINT ck_wa_not_self_related CHECK (related_message_id IS NULL OR related_message_id <> id),
          CONSTRAINT ck_wa_delivery_fields CHECK (
            (delivery_status IS NULL AND delivery_status_at IS NULL)
            OR (delivery_status IS NOT NULL AND delivery_status_at IS NOT NULL
              AND direction = 'OUTBOUND' AND provider_message_id IS NOT NULL)
          ),
          CONSTRAINT ck_wa_content CHECK (jsonb_typeof(content) = 'object'),
          CONSTRAINT ck_wa_attempt_count CHECK (attempt_count >= 0),
          CONSTRAINT ck_wa_lease CHECK (
            (state IN ('PROCESSING', 'SENDING') AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
            OR (state NOT IN ('PROCESSING', 'SENDING') AND lease_token IS NULL AND lease_until IS NULL)
          )
        )
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_wa_inbound_event
          ON public.whatsapp_messages (provider_channel_id, inbound_event_key)
          WHERE direction = 'INBOUND'
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_wa_outbound_intent
          ON public.whatsapp_messages (company_id, outbound_intent_key)
          WHERE direction = 'OUTBOUND'
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_wa_outbound_provider_id
          ON public.whatsapp_messages (provider_channel_id, provider_message_id)
          WHERE direction = 'OUTBOUND' AND provider_message_id IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE UNIQUE INDEX uq_wa_start_token
          ON public.whatsapp_messages (start_token_hash)
          WHERE start_token_hash IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_wa_company_activity
          ON public.whatsapp_messages (company_id, created_at DESC, id)
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_wa_task_activity
          ON public.whatsapp_messages (company_id, task_id, assignment_id, created_at DESC)
          WHERE task_id IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_wa_employee_activity
          ON public.whatsapp_messages (company_id, employee_id, created_at DESC, id)
          WHERE employee_id IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_wa_owner_actor
          ON public.whatsapp_messages (company_id, owner_user_id)
          WHERE owner_user_id IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_wa_snapshot
          ON public.whatsapp_messages (company_id, report_snapshot_id)
          WHERE report_snapshot_id IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_wa_related
          ON public.whatsapp_messages (company_id, related_message_id)
          WHERE related_message_id IS NOT NULL
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_wa_ready
          ON public.whatsapp_messages (company_id, available_at, id)
          WHERE state IN ('RECEIVED', 'QUEUED')
      `,
    );
    await queryRunner.query(
      `
        CREATE INDEX ix_wa_expired_lease
          ON public.whatsapp_messages (company_id, lease_until, id)
          WHERE state IN ('PROCESSING', 'SENDING')
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        DROP TABLE public.whatsapp_messages RESTRICT
      `,
    );
  }
}
