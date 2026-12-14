import type { MigrationInterface, QueryRunner } from 'typeorm';
import { hasPublicSchemaObjects } from '../baseline-schema';
import { DatabaseSafetyError } from '../connection-options';

// Final schema from a disposable replay through migration 0035. The public
// schema and TypeORM ledger are managed by PostgreSQL and TypeORM respectively.
const schema = `
CREATE TYPE public.application_role AS ENUM (
    'ADMIN',
    'EMPLOYEE',
    'SUPERVISOR'
);

CREATE TYPE public.progress_kind AS ENUM (
    'STARTED',
    'PROGRESS',
    'COMPLETED',
    'INCOMPLETE'
);

CREATE TYPE public.reminder_kind AS ENUM (
    'DAILY_1700'
);

CREATE TYPE public.task_origin AS ENUM (
    'WEB',
    'WHATSAPP'
);

CREATE TYPE public.wa_delivery_status AS ENUM (
    'SENT',
    'DELIVERED',
    'READ',
    'FAILED'
);

CREATE TYPE public.wa_direction AS ENUM (
    'INBOUND',
    'OUTBOUND'
);

CREATE TYPE public.wa_kind AS ENUM (
    'INBOUND_MESSAGE',
    'INBOUND_ACTION',
    'STATUS_CALLBACK',
    'TASK_START_PROMPT',
    'TASK_REMINDER',
    'DAILY_REPORT',
    'REPLY'
);

CREATE TYPE public.wa_state AS ENUM (
    'RECEIVED',
    'PROCESSING',
    'PROCESSED',
    'REJECTED',
    'QUEUED',
    'SENDING',
    'SUBMITTED',
    'FAILED',
    'UNCERTAIN',
    'SUPPRESSED'
);

CREATE TYPE public.work_status AS ENUM (
    'PENDING',
    'IN_PROGRESS',
    'COMPLETED'
);

CREATE TABLE public.assistance_conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    task_id uuid NOT NULL,
    requester_user_id uuid NOT NULL,
    recipient_user_id uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT assistance_conversations_check CHECK ((requester_user_id <> recipient_user_id))
);

CREATE TABLE public.assistance_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    sender_user_id uuid NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT assistance_messages_content_check CHECK (((char_length(content) <= 2000) AND (btrim(content) <> ''::text)))
);

CREATE TABLE public.assistance_notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    message_id uuid NOT NULL,
    recipient_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    read_at timestamp with time zone
);

CREATE TABLE public.companies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(120) NOT NULL,
    description character varying(500),
    whatsapp_prefix character varying(32) NOT NULL,
    timezone character varying(64) NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    allows_subcategories boolean DEFAULT true NOT NULL,
    subcategory_parent_id uuid GENERATED ALWAYS AS (
CASE
    WHEN allows_subcategories THEN id
    ELSE NULL::uuid
END) STORED,
    CONSTRAINT ck_companies_name CHECK ((btrim((name)::text) <> ''::text)),
    CONSTRAINT ck_companies_shop_prefix_reserved CHECK (whatsapp_prefix NOT IN ('PSA', 'PDC')),
    CONSTRAINT ck_companies_timezone CHECK (((timezone)::text = 'Asia/Kolkata'::text)),
    CONSTRAINT ck_companies_whatsapp_prefix CHECK ((((whatsapp_prefix)::text ~ '^[A-Z0-9][A-Z0-9 _-]{0,31}$'::text) AND ((whatsapp_prefix)::text = btrim((whatsapp_prefix)::text)) AND (POSITION(('  '::text) IN (whatsapp_prefix)) = 0)))
);

CREATE TABLE public.company_memberships (
    company_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role public.application_role NOT NULL,
    employee_id uuid,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_memberships_team_role CHECK (((role <> 'ADMIN'::public.application_role) = (employee_id IS NOT NULL)))
);

CREATE TABLE public.daily_report_snapshots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    report_date date NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    timezone character varying(64) NOT NULL,
    window_start_at timestamp with time zone NOT NULL,
    cutoff_at timestamp with time zone NOT NULL,
    generated_at timestamp with time zone DEFAULT now() NOT NULL,
    payload_version smallint DEFAULT 1 NOT NULL,
    payload jsonb NOT NULL,
    CONSTRAINT ck_snapshots_payload CHECK ((jsonb_typeof(payload) = 'object'::text)),
    CONSTRAINT ck_snapshots_payload_version CHECK ((payload_version >= 1)),
    CONSTRAINT ck_snapshots_revision CHECK ((revision >= 1)),
    CONSTRAINT ck_snapshots_timestamp_order CHECK (((window_start_at < cutoff_at) AND (generated_at >= cutoff_at))),
    CONSTRAINT ck_snapshots_timezone CHECK (((timezone)::text = 'Asia/Kolkata'::text))
);

CREATE TABLE public.departments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    name character varying(80) NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    subcategory_id uuid,
    CONSTRAINT ck_departments_name CHECK ((btrim((name)::text) <> ''::text))
);

CREATE TABLE public.employee_departments (
    company_id uuid NOT NULL,
    employee_id uuid NOT NULL,
    department_id uuid NOT NULL
);

CREATE TABLE public.employees (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    name character varying(120) NOT NULL,
    whatsapp_number character varying(16),
    whatsapp_verified_at timestamp with time zone,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_employees_name CHECK ((btrim((name)::text) <> ''::text)),
    CONSTRAINT ck_employees_whatsapp_number CHECK (((whatsapp_number IS NULL) OR ((whatsapp_number)::text ~ '^[+][1-9][0-9]{1,14}$'::text))),
    CONSTRAINT ck_employees_whatsapp_verified CHECK (((whatsapp_verified_at IS NULL) OR (whatsapp_number IS NOT NULL)))
);

CREATE TABLE public.revoked_web_sessions (
    fingerprint character varying(43) NOT NULL,
    expires_at timestamp with time zone NOT NULL
);

CREATE TABLE public.subcategories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    name character varying(120) NOT NULL,
    code character varying(32),
    CONSTRAINT ck_subcategories_code CHECK ((((code)::text ~ '^[A-Z][A-Z0-9]{0,31}$'::text) AND ((code)::text <> 'AN'::text))),
    CONSTRAINT subcategories_name_check CHECK ((btrim((name)::text) <> ''::text))
);

CREATE TABLE public.supervisor_departments (
    company_id uuid NOT NULL,
    supervisor_user_id uuid NOT NULL,
    department_id uuid NOT NULL,
    role public.application_role NOT NULL,
    CONSTRAINT ck_supervisor_department_role CHECK (((role)::text = 'SUPERVISOR'::text))
);

CREATE TABLE public.task_assignment_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    task_id uuid NOT NULL,
    action text NOT NULL,
    actor_user_id uuid,
    actor_name text,
    occurred_at timestamp with time zone NOT NULL,
    previous_assignees jsonb NOT NULL,
    new_assignees jsonb NOT NULL,
    previous_department_id uuid,
    department_id uuid,
    department_name text,
    CONSTRAINT task_assignment_history_action_check CHECK ((action = ANY (ARRAY['INITIAL'::text, 'CHANGED'::text, 'LEGACY_ADDED'::text, 'LEGACY_REMOVED'::text]))),
    CONSTRAINT task_assignment_history_check1 CHECK (((actor_user_id IS NOT NULL) OR (action = 'LEGACY_REMOVED'::text))),
    CONSTRAINT task_assignment_history_new_assignees_check CHECK ((jsonb_typeof(new_assignees) = 'array'::text)),
    CONSTRAINT task_assignment_history_previous_assignees_check CHECK ((jsonb_typeof(previous_assignees) = 'array'::text))
);

CREATE TABLE public.task_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    task_id uuid NOT NULL,
    employee_id uuid NOT NULL,
    assigned_by_user_id uuid NOT NULL,
    status public.work_status DEFAULT 'PENDING'::public.work_status NOT NULL,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    unassigned_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_assignments_lifecycle CHECK ((((status = 'PENDING'::public.work_status) AND (started_at IS NULL) AND (completed_at IS NULL)) OR ((status = 'IN_PROGRESS'::public.work_status) AND (started_at IS NOT NULL) AND (completed_at IS NULL)) OR ((status = 'COMPLETED'::public.work_status) AND (started_at IS NOT NULL) AND (completed_at IS NOT NULL)))),
    CONSTRAINT ck_assignments_timestamp_order CHECK ((((started_at IS NULL) OR (started_at >= assigned_at)) AND ((completed_at IS NULL) OR (completed_at >= started_at)) AND ((unassigned_at IS NULL) OR ((unassigned_at >= assigned_at) AND ((started_at IS NULL) OR (unassigned_at >= started_at)) AND ((completed_at IS NULL) OR (unassigned_at >= completed_at))))))
);

CREATE TABLE public.task_progress_updates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    kind public.progress_kind NOT NULL,
    source public.task_origin NOT NULL,
    source_message_id uuid,
    recorded_by_user_id uuid,
    client_request_key uuid,
    note text,
    quantity_done numeric(14,3),
    occurred_at timestamp with time zone NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    photo_bytes bytea,
    photo_mime text,
    employee_name text,
    department_id uuid,
    incomplete_reason text,
    CONSTRAINT ck_progress_incomplete_reason CHECK (
CASE
    WHEN ((kind)::text = 'INCOMPLETE'::text) THEN ((source = 'WEB'::public.task_origin) AND (incomplete_reason IS NOT NULL) AND ((char_length(incomplete_reason) >= 3) AND (char_length(incomplete_reason) <= 2000)) AND (incomplete_reason ~ '[^[:space:]]'::text))
    ELSE (incomplete_reason IS NULL)
END),
    CONSTRAINT ck_progress_note CHECK (((note IS NULL) OR (btrim(note) <> ''::text))),
    CONSTRAINT ck_progress_quantity CHECK (((quantity_done IS NULL) OR ((quantity_done >= (0)::numeric) AND (quantity_done < 'Infinity'::numeric)))),
    CONSTRAINT ck_progress_requires_update CHECK (((kind <> 'PROGRESS'::public.progress_kind) OR (note IS NOT NULL) OR (quantity_done IS NOT NULL))),
    CONSTRAINT ck_progress_source CHECK ((((source = 'WHATSAPP'::public.task_origin) AND (source_message_id IS NOT NULL) AND (recorded_by_user_id IS NULL) AND (client_request_key IS NULL)) OR ((source = 'WEB'::public.task_origin) AND (recorded_by_user_id IS NOT NULL) AND (source_message_id IS NULL)))),
    CONSTRAINT ck_progress_start_has_no_update CHECK (((kind <> 'STARTED'::public.progress_kind) OR ((note IS NULL) AND (quantity_done IS NULL)))),
    CONSTRAINT ck_progress_web_photo CHECK ((((photo_bytes IS NULL) AND (photo_mime IS NULL)) OR ((photo_bytes IS NOT NULL) AND (photo_mime IS NOT NULL) AND (source = 'WEB'::public.task_origin) AND ((kind)::text = ANY (ARRAY['COMPLETED'::text, 'INCOMPLETE'::text])) AND (photo_mime = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/webp'::text])) AND ((octet_length(photo_bytes) >= 1) AND (octet_length(photo_bytes) <= 2097152)))))
);

CREATE TABLE public.task_reminder_deliveries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    reminder_type public.reminder_kind DEFAULT 'DAILY_1700'::public.reminder_kind NOT NULL,
    local_date date NOT NULL,
    scheduled_at timestamp with time zone NOT NULL,
    timezone character varying(64) NOT NULL,
    message_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_reminders_timezone CHECK (((timezone)::text = 'Asia/Kolkata'::text))
);

CREATE TABLE public.tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    created_by_user_id uuid NOT NULL,
    origin public.task_origin NOT NULL,
    origin_message_id uuid,
    create_request_key uuid,
    title character varying(255) NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    target_quantity numeric(14,3),
    quantity_unit character varying(32),
    due_at timestamp with time zone NOT NULL,
    status public.work_status DEFAULT 'PENDING'::public.work_status NOT NULL,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    assigned_by uuid,
    department_id uuid,
    original_assigner_user_id uuid,
    priority text,
    reference_id character varying(10) NOT NULL,
    CONSTRAINT ck_tasks_lifecycle CHECK ((((status = 'PENDING'::public.work_status) AND (started_at IS NULL) AND (completed_at IS NULL)) OR ((status = 'IN_PROGRESS'::public.work_status) AND (started_at IS NOT NULL) AND (completed_at IS NULL)) OR ((status = 'COMPLETED'::public.work_status) AND (started_at IS NOT NULL) AND (completed_at IS NOT NULL)))),
    CONSTRAINT ck_tasks_origin CHECK ((((origin = 'WHATSAPP'::public.task_origin) AND (origin_message_id IS NOT NULL) AND (create_request_key IS NULL)) OR ((origin = 'WEB'::public.task_origin) AND (origin_message_id IS NULL)))),
    CONSTRAINT ck_tasks_priority CHECK ((priority = ANY (ARRAY['LOW'::text, 'MEDIUM'::text, 'HIGH'::text, 'CRITICAL'::text]))),
    CONSTRAINT ck_tasks_quantity CHECK ((((target_quantity IS NULL) AND (quantity_unit IS NULL)) OR ((target_quantity IS NOT NULL) AND (quantity_unit IS NOT NULL) AND (target_quantity > (0)::numeric) AND (target_quantity < 'Infinity'::numeric) AND (btrim((quantity_unit)::text) <> ''::text)))),
    CONSTRAINT ck_tasks_timestamp_order CHECK ((((started_at IS NULL) OR (started_at >= created_at)) AND ((completed_at IS NULL) OR (completed_at >= started_at)))),
    CONSTRAINT ck_tasks_title CHECK ((btrim((title)::text) <> ''::text))
);

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email character varying(254) NOT NULL,
    display_name character varying(120) NOT NULL,
    password_hash text NOT NULL,
    role public.application_role NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    auth_version integer DEFAULT 1 NOT NULL,
    whatsapp_number character varying(16),
    whatsapp_verified_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_shared_team_account boolean DEFAULT false NOT NULL,
    CONSTRAINT ck_users_auth_version CHECK ((auth_version >= 1)),
    CONSTRAINT ck_users_display_name CHECK ((btrim((display_name)::text) <> ''::text)),
    CONSTRAINT ck_users_email CHECK ((((email)::text = lower(btrim((email)::text))) AND (btrim((email)::text) <> ''::text))),
    CONSTRAINT ck_users_password_hash CHECK ((btrim(password_hash) <> ''::text)),
    CONSTRAINT ck_users_whatsapp_number CHECK (((whatsapp_number IS NULL) OR ((whatsapp_number)::text ~ '^[+][1-9][0-9]{1,14}$'::text))),
    CONSTRAINT ck_users_whatsapp_role CHECK (((whatsapp_number IS NULL) OR (role = 'ADMIN'::public.application_role))),
    CONSTRAINT ck_users_whatsapp_verified CHECK (((whatsapp_verified_at IS NULL) OR (whatsapp_number IS NOT NULL)))
);

CREATE TABLE public.whatsapp_dashboard_events (
    sender_key character varying(64) NOT NULL,
    event_id character varying(255) NOT NULL,
    user_id uuid NOT NULL,
    state character varying(16) NOT NULL,
    session_version integer,
    submitted_parts integer DEFAULT 0 NOT NULL,
    last_error_code character varying(80),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT whatsapp_dashboard_events_event_id_check CHECK ((btrim((event_id)::text) <> ''::text)),
    CONSTRAINT whatsapp_dashboard_events_sender_key_check CHECK (((sender_key)::text ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT whatsapp_dashboard_events_state_check CHECK (state IN ('PROCESSING', 'PREPARED', 'SENDING', 'SUBMITTED', 'FAILED', 'UNCERTAIN', 'REJECTED')),
    CONSTRAINT whatsapp_dashboard_events_submitted_parts_check CHECK ((submitted_parts >= 0))
);

CREATE TABLE public.whatsapp_dashboard_sessions (
    sender_key character varying(64) NOT NULL,
    user_id uuid NOT NULL,
    role public.application_role NOT NULL,
    auth_version integer NOT NULL,
    version integer NOT NULL,
    context jsonb NOT NULL,
    offers jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT whatsapp_dashboard_sessions_auth_version_check CHECK ((auth_version > 0)),
    CONSTRAINT whatsapp_dashboard_sessions_check CHECK ((expires_at > created_at)),
    CONSTRAINT whatsapp_dashboard_sessions_context_check CHECK ((jsonb_typeof(context) = 'object'::text)),
    CONSTRAINT whatsapp_dashboard_sessions_offers_check CHECK (((jsonb_typeof(offers) = 'array'::text) AND (jsonb_array_length(offers) <= 10))),
    CONSTRAINT whatsapp_dashboard_sessions_sender_key_check CHECK (((sender_key)::text ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT whatsapp_dashboard_sessions_version_check CHECK ((version > 0))
);

CREATE TABLE public.whatsapp_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL,
    provider_channel_id character varying(128) NOT NULL,
    direction public.wa_direction NOT NULL,
    kind public.wa_kind NOT NULL,
    state public.wa_state NOT NULL,
    provider_message_id character varying(255),
    inbound_event_key character varying(255),
    outbound_intent_key character varying(255),
    peer_number character varying(16),
    employee_id uuid,
    owner_user_id uuid,
    task_id uuid,
    assignment_id uuid,
    report_snapshot_id uuid,
    related_message_id uuid,
    start_token_hash bytea,
    start_token_expires_at timestamp with time zone,
    content jsonb DEFAULT '{}'::jsonb NOT NULL,
    delivery_status public.wa_delivery_status,
    delivery_status_at timestamp with time zone,
    provider_occurred_at timestamp with time zone,
    available_at timestamp with time zone DEFAULT now() NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    lease_token uuid,
    lease_until timestamp with time zone,
    last_error_code character varying(80),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_wa_assignment_task CHECK (((assignment_id IS NULL) OR (task_id IS NOT NULL))),
    CONSTRAINT ck_wa_attempt_count CHECK ((attempt_count >= 0)),
    CONSTRAINT ck_wa_content CHECK ((jsonb_typeof(content) = 'object'::text)),
    CONSTRAINT ck_wa_delivery_fields CHECK ((((delivery_status IS NULL) AND (delivery_status_at IS NULL)) OR ((delivery_status IS NOT NULL) AND (delivery_status_at IS NOT NULL) AND (direction = 'OUTBOUND'::public.wa_direction) AND (provider_message_id IS NOT NULL)))),
    CONSTRAINT ck_wa_direction_kind_state_keys CHECK ((((direction = 'INBOUND'::public.wa_direction) AND (kind = ANY (ARRAY['INBOUND_MESSAGE'::public.wa_kind, 'INBOUND_ACTION'::public.wa_kind, 'STATUS_CALLBACK'::public.wa_kind])) AND (state = ANY (ARRAY['RECEIVED'::public.wa_state, 'PROCESSING'::public.wa_state, 'PROCESSED'::public.wa_state, 'REJECTED'::public.wa_state])) AND (inbound_event_key IS NOT NULL) AND (btrim((inbound_event_key)::text) <> ''::text) AND (outbound_intent_key IS NULL)) OR ((direction = 'OUTBOUND'::public.wa_direction) AND (kind = ANY (ARRAY['TASK_START_PROMPT'::public.wa_kind, 'TASK_REMINDER'::public.wa_kind, 'DAILY_REPORT'::public.wa_kind, 'REPLY'::public.wa_kind])) AND (state = ANY (ARRAY['QUEUED'::public.wa_state, 'SENDING'::public.wa_state, 'SUBMITTED'::public.wa_state, 'FAILED'::public.wa_state, 'UNCERTAIN'::public.wa_state, 'SUPPRESSED'::public.wa_state])) AND (outbound_intent_key IS NOT NULL) AND (btrim((outbound_intent_key)::text) <> ''::text) AND (inbound_event_key IS NULL)))),
    CONSTRAINT ck_wa_lease CHECK ((((state = ANY (ARRAY['PROCESSING'::public.wa_state, 'SENDING'::public.wa_state])) AND (lease_token IS NOT NULL) AND (lease_until IS NOT NULL)) OR ((state <> ALL (ARRAY['PROCESSING'::public.wa_state, 'SENDING'::public.wa_state])) AND (lease_token IS NULL) AND (lease_until IS NULL)))),
    CONSTRAINT ck_wa_not_self_related CHECK (((related_message_id IS NULL) OR (related_message_id <> id))),
    CONSTRAINT ck_wa_one_participant CHECK (((employee_id IS NULL) OR (owner_user_id IS NULL))),
    CONSTRAINT ck_wa_peer_number CHECK ((((peer_number IS NULL) AND (kind = 'STATUS_CALLBACK'::public.wa_kind)) OR ((peer_number IS NOT NULL) AND ((peer_number)::text ~ '^[+][1-9][0-9]{1,14}$'::text)))),
    CONSTRAINT ck_wa_provider_channel CHECK ((btrim((provider_channel_id)::text) <> ''::text)),
    CONSTRAINT ck_wa_report_link CHECK ((((kind = 'DAILY_REPORT'::public.wa_kind) AND (report_snapshot_id IS NOT NULL) AND (owner_user_id IS NOT NULL) AND (task_id IS NULL) AND (assignment_id IS NULL)) OR ((kind <> 'DAILY_REPORT'::public.wa_kind) AND (report_snapshot_id IS NULL)))),
    CONSTRAINT ck_wa_start_token CHECK ((((kind = 'TASK_START_PROMPT'::public.wa_kind) AND (start_token_hash IS NOT NULL) AND (octet_length(start_token_hash) = 32) AND (start_token_expires_at IS NOT NULL) AND (start_token_expires_at > created_at)) OR ((kind <> 'TASK_START_PROMPT'::public.wa_kind) AND (start_token_hash IS NULL) AND (start_token_expires_at IS NULL)))),
    CONSTRAINT ck_wa_submitted_provider_id CHECK (((state <> 'SUBMITTED'::public.wa_state) OR ((provider_message_id IS NOT NULL) AND (btrim((provider_message_id)::text) <> ''::text)))),
    CONSTRAINT ck_wa_task_message_recipient CHECK (((kind <> ALL (ARRAY['TASK_START_PROMPT'::public.wa_kind, 'TASK_REMINDER'::public.wa_kind])) OR ((assignment_id IS NOT NULL) AND (employee_id IS NOT NULL))))
);

ALTER TABLE ONLY public.assistance_conversations
    ADD CONSTRAINT assistance_conversations_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE ONLY public.assistance_conversations
    ADD CONSTRAINT assistance_conversations_company_id_task_id_requester_user__key UNIQUE (company_id, task_id, requester_user_id, recipient_user_id);

ALTER TABLE ONLY public.assistance_conversations
    ADD CONSTRAINT assistance_conversations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.assistance_messages
    ADD CONSTRAINT assistance_messages_company_id_conversation_id_id_key UNIQUE (company_id, conversation_id, id);

ALTER TABLE ONLY public.assistance_messages
    ADD CONSTRAINT assistance_messages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.assistance_notifications
    ADD CONSTRAINT assistance_notifications_message_id_key UNIQUE (message_id);

ALTER TABLE ONLY public.assistance_notifications
    ADD CONSTRAINT assistance_notifications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.companies
    ADD CONSTRAINT companies_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.company_memberships
    ADD CONSTRAINT company_memberships_pkey PRIMARY KEY (company_id, user_id);

ALTER TABLE ONLY public.daily_report_snapshots
    ADD CONSTRAINT daily_report_snapshots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.departments
    ADD CONSTRAINT departments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.employee_departments
    ADD CONSTRAINT employee_departments_pkey PRIMARY KEY (company_id, employee_id, department_id);

ALTER TABLE ONLY public.employees
    ADD CONSTRAINT employees_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.revoked_web_sessions
    ADD CONSTRAINT revoked_web_sessions_pkey PRIMARY KEY (fingerprint);

ALTER TABLE ONLY public.subcategories
    ADD CONSTRAINT subcategories_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE ONLY public.subcategories
    ADD CONSTRAINT subcategories_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.supervisor_departments
    ADD CONSTRAINT supervisor_departments_pkey PRIMARY KEY (company_id, supervisor_user_id, department_id);

ALTER TABLE ONLY public.task_assignment_history
    ADD CONSTRAINT task_assignment_history_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.task_assignments
    ADD CONSTRAINT task_assignments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.task_progress_updates
    ADD CONSTRAINT task_progress_updates_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.task_reminder_deliveries
    ADD CONSTRAINT task_reminder_deliveries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT tasks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.task_assignments
    ADD CONSTRAINT uq_assignments_company_id UNIQUE (company_id, id);

ALTER TABLE ONLY public.task_assignments
    ADD CONSTRAINT uq_assignments_company_task_id UNIQUE (company_id, task_id, id);

ALTER TABLE ONLY public.companies
    ADD CONSTRAINT uq_companies_subcategory_parent_id UNIQUE (subcategory_parent_id);

ALTER TABLE ONLY public.companies
    ADD CONSTRAINT uq_companies_whatsapp_prefix UNIQUE (whatsapp_prefix);

ALTER TABLE ONLY public.departments
    ADD CONSTRAINT uq_departments_company_id UNIQUE (company_id, id);

ALTER TABLE ONLY public.employees
    ADD CONSTRAINT uq_employees_company_id UNIQUE (company_id, id);

ALTER TABLE ONLY public.company_memberships
    ADD CONSTRAINT uq_memberships_company_user_role UNIQUE (company_id, user_id, role);

ALTER TABLE ONLY public.task_reminder_deliveries
    ADD CONSTRAINT uq_reminders_message UNIQUE (company_id, message_id);

ALTER TABLE ONLY public.task_reminder_deliveries
    ADD CONSTRAINT uq_reminders_reservation UNIQUE (company_id, assignment_id, reminder_type, local_date);

ALTER TABLE ONLY public.daily_report_snapshots
    ADD CONSTRAINT uq_snapshots_company_id UNIQUE (company_id, id);

ALTER TABLE ONLY public.daily_report_snapshots
    ADD CONSTRAINT uq_snapshots_date_revision UNIQUE (company_id, report_date, revision);

ALTER TABLE ONLY public.subcategories
    ADD CONSTRAINT uq_subcategories_code UNIQUE (code);

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT uq_tasks_company_id UNIQUE (company_id, id);

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT uq_tasks_reference_id UNIQUE (reference_id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT uq_users_email UNIQUE (email);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT uq_users_id_role UNIQUE (id, role);

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT uq_wa_company_id UNIQUE (company_id, id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.whatsapp_dashboard_events
    ADD CONSTRAINT whatsapp_dashboard_events_pkey PRIMARY KEY (sender_key, event_id);

ALTER TABLE ONLY public.whatsapp_dashboard_sessions
    ADD CONSTRAINT whatsapp_dashboard_sessions_pkey PRIMARY KEY (sender_key);

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT whatsapp_messages_pkey PRIMARY KEY (id);

CREATE INDEX ix_assignments_actor ON public.task_assignments USING btree (company_id, assigned_by_user_id);

CREATE INDEX ix_assignments_employee_work ON public.task_assignments USING btree (company_id, employee_id, assigned_at DESC, id);

CREATE INDEX ix_assistance_conversation_unread ON public.assistance_notifications USING btree (company_id, recipient_user_id, conversation_id) WHERE (read_at IS NULL);

CREATE INDEX ix_assistance_message_history ON public.assistance_messages USING btree (company_id, conversation_id, created_at, id);

CREATE INDEX ix_assistance_recipient ON public.assistance_conversations USING btree (company_id, recipient_user_id, updated_at DESC);

CREATE INDEX ix_assistance_requester ON public.assistance_conversations USING btree (company_id, requester_user_id, updated_at DESC);

CREATE INDEX ix_assistance_unread ON public.assistance_notifications USING btree (company_id, recipient_user_id, created_at DESC, id) WHERE (read_at IS NULL);

CREATE INDEX ix_dashboard_event_created ON public.whatsapp_dashboard_events USING btree (created_at);

CREATE INDEX ix_dashboard_session_expiry ON public.whatsapp_dashboard_sessions USING btree (expires_at);

CREATE INDEX ix_departments_company_active_name ON public.departments USING btree (company_id, is_active, name, id);

CREATE INDEX ix_departments_subcategory ON public.departments USING btree (company_id, subcategory_id) WHERE (subcategory_id IS NOT NULL);

CREATE INDEX ix_employee_department_roster ON public.employee_departments USING btree (company_id, department_id, employee_id);

CREATE INDEX ix_employees_company_active_name ON public.employees USING btree (company_id, is_active, name, id);

CREATE INDEX ix_memberships_user_active ON public.company_memberships USING btree (user_id, is_active, company_id);

CREATE INDEX ix_progress_assignment_time ON public.task_progress_updates USING btree (company_id, assignment_id, occurred_at DESC, recorded_at DESC, id);

CREATE INDEX ix_progress_company_cutoff ON public.task_progress_updates USING btree (company_id, occurred_at, recorded_at, assignment_id);

CREATE INDEX ix_progress_web_actor ON public.task_progress_updates USING btree (company_id, recorded_by_user_id) WHERE (recorded_by_user_id IS NOT NULL);

CREATE INDEX ix_reminders_company_date ON public.task_reminder_deliveries USING btree (company_id, local_date DESC, scheduled_at DESC, id);

CREATE INDEX ix_revoked_web_sessions_expires_at ON public.revoked_web_sessions USING btree (expires_at);

CREATE INDEX ix_supervisor_department_lookup ON public.supervisor_departments USING btree (company_id, department_id, supervisor_user_id);

CREATE INDEX ix_task_assignment_history_time ON public.task_assignment_history USING btree (company_id, task_id, occurred_at, id);

CREATE INDEX ix_task_progress_submission ON public.task_progress_updates USING btree (company_id, assignment_id, recorded_at DESC, id DESC);

CREATE INDEX ix_tasks_company_created ON public.tasks USING btree (company_id, created_at DESC, id);

CREATE INDEX ix_tasks_company_creator ON public.tasks USING btree (company_id, created_by_user_id, created_at DESC, id);

CREATE INDEX ix_tasks_company_due_open ON public.tasks USING btree (company_id, due_at, id) WHERE (status = ANY (ARRAY['PENDING'::public.work_status, 'IN_PROGRESS'::public.work_status]));

CREATE INDEX ix_tasks_department_created ON public.tasks USING btree (company_id, department_id, created_at DESC, id) WHERE (department_id IS NOT NULL);

CREATE INDEX ix_wa_company_activity ON public.whatsapp_messages USING btree (company_id, created_at DESC, id);

CREATE INDEX ix_wa_employee_activity ON public.whatsapp_messages USING btree (company_id, employee_id, created_at DESC, id) WHERE (employee_id IS NOT NULL);

CREATE INDEX ix_wa_expired_lease ON public.whatsapp_messages USING btree (company_id, lease_until, id) WHERE (state = ANY (ARRAY['PROCESSING'::public.wa_state, 'SENDING'::public.wa_state]));

CREATE INDEX ix_wa_owner_actor ON public.whatsapp_messages USING btree (company_id, owner_user_id) WHERE (owner_user_id IS NOT NULL);

CREATE INDEX ix_wa_ready ON public.whatsapp_messages USING btree (company_id, available_at, id) WHERE (state = ANY (ARRAY['RECEIVED'::public.wa_state, 'QUEUED'::public.wa_state]));

CREATE INDEX ix_wa_related ON public.whatsapp_messages USING btree (company_id, related_message_id) WHERE (related_message_id IS NOT NULL);

CREATE INDEX ix_wa_snapshot ON public.whatsapp_messages USING btree (company_id, report_snapshot_id) WHERE (report_snapshot_id IS NOT NULL);

CREATE INDEX ix_wa_task_activity ON public.whatsapp_messages USING btree (company_id, task_id, assignment_id, created_at DESC) WHERE (task_id IS NOT NULL);

CREATE UNIQUE INDEX uq_assignments_current_employee ON public.task_assignments USING btree (company_id, task_id, employee_id) WHERE (unassigned_at IS NULL);

CREATE UNIQUE INDEX uq_departments_company_name ON public.departments USING btree (company_id, subcategory_id, lower(btrim((name)::text))) NULLS NOT DISTINCT;

CREATE UNIQUE INDEX uq_employees_company_whatsapp ON public.employees USING btree (company_id, whatsapp_number) WHERE (whatsapp_number IS NOT NULL);

CREATE UNIQUE INDEX uq_memberships_employee_record ON public.company_memberships USING btree (company_id, employee_id) WHERE (employee_id IS NOT NULL);

CREATE UNIQUE INDEX uq_progress_completed ON public.task_progress_updates USING btree (company_id, assignment_id) WHERE (kind = 'COMPLETED'::public.progress_kind);

CREATE UNIQUE INDEX uq_progress_source_message ON public.task_progress_updates USING btree (company_id, source_message_id) WHERE (source_message_id IS NOT NULL);

CREATE UNIQUE INDEX uq_progress_started ON public.task_progress_updates USING btree (company_id, assignment_id) WHERE (kind = 'STARTED'::public.progress_kind);

CREATE UNIQUE INDEX uq_progress_web_request ON public.task_progress_updates USING btree (company_id, assignment_id, client_request_key) WHERE (client_request_key IS NOT NULL);

CREATE UNIQUE INDEX uq_subcategory_name ON public.subcategories USING btree (company_id, lower(btrim((name)::text)));

CREATE UNIQUE INDEX uq_tasks_origin_message ON public.tasks USING btree (company_id, origin_message_id) WHERE (origin_message_id IS NOT NULL);

CREATE UNIQUE INDEX uq_tasks_web_request ON public.tasks USING btree (company_id, created_by_user_id, create_request_key) WHERE (create_request_key IS NOT NULL);

CREATE UNIQUE INDEX uq_users_whatsapp_number ON public.users USING btree (whatsapp_number) WHERE (whatsapp_number IS NOT NULL);

CREATE UNIQUE INDEX uq_wa_inbound_event ON public.whatsapp_messages USING btree (provider_channel_id, inbound_event_key) WHERE (direction = 'INBOUND'::public.wa_direction);

CREATE UNIQUE INDEX uq_wa_outbound_intent ON public.whatsapp_messages USING btree (company_id, outbound_intent_key) WHERE (direction = 'OUTBOUND'::public.wa_direction);

CREATE UNIQUE INDEX uq_wa_outbound_provider_id ON public.whatsapp_messages USING btree (provider_channel_id, provider_message_id) WHERE ((direction = 'OUTBOUND'::public.wa_direction) AND (provider_message_id IS NOT NULL));

CREATE UNIQUE INDEX uq_wa_start_token ON public.whatsapp_messages USING btree (start_token_hash) WHERE (start_token_hash IS NOT NULL);

CREATE FUNCTION public.provision_company(owner_id uuid, owner_version integer, company_name text, company_description text, department_names text[], active boolean, preferred_prefix text) RETURNS TABLE(id uuid, name character varying, description character varying, whatsapp_prefix character varying, is_active boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
      DECLARE
        company_id_to_create uuid := pg_catalog.gen_random_uuid();
        candidate text;
        reserved boolean := false;
      BEGIN
        IF pg_catalog.current_setting('tms.user_id', true) IS DISTINCT FROM owner_id::text THEN
          RAISE EXCEPTION 'Owner context is required' USING ERRCODE = '42501';
        END IF;
        PERFORM 1 FROM public.users u WHERE u.id = owner_id
          AND u.role = 'ADMIN' AND u.auth_version = owner_version AND u.is_active FOR SHARE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Active Owner is required' USING ERRCODE = '42501';
        END IF;
        FOR attempt IN 1..2 LOOP
          candidate := CASE WHEN attempt = 1 THEN preferred_prefix
            ELSE pg_catalog.rtrim(pg_catalog.left(preferred_prefix, 23)) || '-' ||
              pg_catalog.upper(pg_catalog.left(company_id_to_create::text, 8)) END;
          INSERT INTO public.companies (id, name, description, whatsapp_prefix, timezone, is_active)
            VALUES (company_id_to_create, company_name, company_description, candidate, 'Asia/Kolkata', active)
            ON CONFLICT ON CONSTRAINT uq_companies_whatsapp_prefix DO NOTHING;
          reserved := FOUND;
          EXIT WHEN reserved;
        END LOOP;
        IF NOT reserved THEN
          RAISE EXCEPTION 'Company prefix is already reserved' USING ERRCODE = '23505';
        END IF;
        INSERT INTO public.company_memberships (company_id, user_id, role)
          VALUES (company_id_to_create, owner_id, 'ADMIN');
        INSERT INTO public.departments (company_id, name)
          SELECT company_id_to_create, department FROM pg_catalog.unnest(department_names) AS input(department);
        RETURN QUERY SELECT c.id, c.name, c.description, c.whatsapp_prefix, c.is_active
          FROM public.companies c WHERE c.id = company_id_to_create;
      END;
      $$;

CREATE FUNCTION public.reject_task_assignment_history_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
      BEGIN
        RAISE EXCEPTION 'Task assignment history is append-only.' USING ERRCODE = '42501';
      END;
      $$;

CREATE TRIGGER task_assignment_history_append_only BEFORE DELETE OR UPDATE OR TRUNCATE ON public.task_assignment_history FOR EACH STATEMENT EXECUTE FUNCTION public.reject_task_assignment_history_mutation();

ALTER TABLE public.task_assignment_history ENABLE ALWAYS TRIGGER task_assignment_history_append_only;

ALTER TABLE ONLY public.assistance_conversations
    ADD CONSTRAINT assistance_conversations_company_id_recipient_user_id_fkey FOREIGN KEY (company_id, recipient_user_id) REFERENCES public.company_memberships(company_id, user_id);

ALTER TABLE ONLY public.assistance_conversations
    ADD CONSTRAINT assistance_conversations_company_id_requester_user_id_fkey FOREIGN KEY (company_id, requester_user_id) REFERENCES public.company_memberships(company_id, user_id);

ALTER TABLE ONLY public.assistance_conversations
    ADD CONSTRAINT assistance_conversations_company_id_task_id_fkey FOREIGN KEY (company_id, task_id) REFERENCES public.tasks(company_id, id);

ALTER TABLE ONLY public.assistance_messages
    ADD CONSTRAINT assistance_messages_company_id_conversation_id_fkey FOREIGN KEY (company_id, conversation_id) REFERENCES public.assistance_conversations(company_id, id);

ALTER TABLE ONLY public.assistance_messages
    ADD CONSTRAINT assistance_messages_company_id_sender_user_id_fkey FOREIGN KEY (company_id, sender_user_id) REFERENCES public.company_memberships(company_id, user_id);

ALTER TABLE ONLY public.assistance_notifications
    ADD CONSTRAINT assistance_notifications_company_id_conversation_id_messag_fkey FOREIGN KEY (company_id, conversation_id, message_id) REFERENCES public.assistance_messages(company_id, conversation_id, id);

ALTER TABLE ONLY public.assistance_notifications
    ADD CONSTRAINT assistance_notifications_company_id_recipient_user_id_fkey FOREIGN KEY (company_id, recipient_user_id) REFERENCES public.company_memberships(company_id, user_id);

ALTER TABLE ONLY public.employee_departments
    ADD CONSTRAINT employee_location_departments_company_id_employee_id_fkey FOREIGN KEY (company_id, employee_id) REFERENCES public.employees(company_id, id);

ALTER TABLE ONLY public.task_assignment_history
    ADD CONSTRAINT fk_assignment_history_department FOREIGN KEY (company_id, department_id) REFERENCES public.departments(company_id, id);

ALTER TABLE ONLY public.task_assignments
    ADD CONSTRAINT fk_assignments_actor FOREIGN KEY (company_id, assigned_by_user_id) REFERENCES public.company_memberships(company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.task_assignments
    ADD CONSTRAINT fk_assignments_company FOREIGN KEY (company_id) REFERENCES public.companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.task_assignments
    ADD CONSTRAINT fk_assignments_employee FOREIGN KEY (company_id, employee_id) REFERENCES public.employees(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.task_assignments
    ADD CONSTRAINT fk_assignments_task FOREIGN KEY (company_id, task_id) REFERENCES public.tasks(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.departments
    ADD CONSTRAINT fk_departments_company FOREIGN KEY (company_id) REFERENCES public.companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.departments
    ADD CONSTRAINT fk_departments_subcategory FOREIGN KEY (company_id, subcategory_id) REFERENCES public.subcategories(company_id, id);

ALTER TABLE ONLY public.employee_departments
    ADD CONSTRAINT fk_employee_department FOREIGN KEY (company_id, department_id) REFERENCES public.departments(company_id, id);

ALTER TABLE ONLY public.employees
    ADD CONSTRAINT fk_employees_company FOREIGN KEY (company_id) REFERENCES public.companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.company_memberships
    ADD CONSTRAINT fk_memberships_company FOREIGN KEY (company_id) REFERENCES public.companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.company_memberships
    ADD CONSTRAINT fk_memberships_employee FOREIGN KEY (company_id, employee_id) REFERENCES public.employees(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.company_memberships
    ADD CONSTRAINT fk_memberships_user_role FOREIGN KEY (user_id, role) REFERENCES public.users(id, role) ON DELETE RESTRICT DEFERRABLE;

ALTER TABLE ONLY public.task_progress_updates
    ADD CONSTRAINT fk_progress_assignment FOREIGN KEY (company_id, assignment_id) REFERENCES public.task_assignments(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.task_progress_updates
    ADD CONSTRAINT fk_progress_company FOREIGN KEY (company_id) REFERENCES public.companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.task_progress_updates
    ADD CONSTRAINT fk_progress_department FOREIGN KEY (company_id, department_id) REFERENCES public.departments(company_id, id);

ALTER TABLE ONLY public.task_progress_updates
    ADD CONSTRAINT fk_progress_message FOREIGN KEY (company_id, source_message_id) REFERENCES public.whatsapp_messages(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.task_progress_updates
    ADD CONSTRAINT fk_progress_web_actor FOREIGN KEY (company_id, recorded_by_user_id) REFERENCES public.company_memberships(company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.task_reminder_deliveries
    ADD CONSTRAINT fk_reminders_assignment FOREIGN KEY (company_id, assignment_id) REFERENCES public.task_assignments(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.task_reminder_deliveries
    ADD CONSTRAINT fk_reminders_company FOREIGN KEY (company_id) REFERENCES public.companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.task_reminder_deliveries
    ADD CONSTRAINT fk_reminders_message FOREIGN KEY (company_id, message_id) REFERENCES public.whatsapp_messages(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.daily_report_snapshots
    ADD CONSTRAINT fk_snapshots_company FOREIGN KEY (company_id) REFERENCES public.companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.subcategories
    ADD CONSTRAINT fk_subcategories_enabled_company FOREIGN KEY (company_id) REFERENCES public.companies(subcategory_parent_id);

ALTER TABLE ONLY public.supervisor_departments
    ADD CONSTRAINT fk_supervisor_department_department FOREIGN KEY (company_id, department_id) REFERENCES public.departments(company_id, id);

ALTER TABLE ONLY public.supervisor_departments
    ADD CONSTRAINT fk_supervisor_department_membership FOREIGN KEY (company_id, supervisor_user_id, role) REFERENCES public.company_memberships(company_id, user_id, role);

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT fk_tasks_assigned_by FOREIGN KEY (assigned_by) REFERENCES public.users(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT fk_tasks_company FOREIGN KEY (company_id) REFERENCES public.companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT fk_tasks_creator FOREIGN KEY (company_id, created_by_user_id) REFERENCES public.company_memberships(company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT fk_tasks_department FOREIGN KEY (company_id, department_id) REFERENCES public.departments(company_id, id);

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT fk_tasks_origin_message FOREIGN KEY (company_id, origin_message_id) REFERENCES public.whatsapp_messages(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT fk_tasks_original_assigner FOREIGN KEY (company_id, original_assigner_user_id) REFERENCES public.company_memberships(company_id, user_id);

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT fk_wa_assignment FOREIGN KEY (company_id, task_id, assignment_id) REFERENCES public.task_assignments(company_id, task_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT fk_wa_company FOREIGN KEY (company_id) REFERENCES public.companies(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT fk_wa_employee FOREIGN KEY (company_id, employee_id) REFERENCES public.employees(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT fk_wa_owner FOREIGN KEY (company_id, owner_user_id) REFERENCES public.company_memberships(company_id, user_id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT fk_wa_related_message FOREIGN KEY (company_id, related_message_id) REFERENCES public.whatsapp_messages(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT fk_wa_snapshot FOREIGN KEY (company_id, report_snapshot_id) REFERENCES public.daily_report_snapshots(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT fk_wa_task FOREIGN KEY (company_id, task_id) REFERENCES public.tasks(company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE ONLY public.task_assignment_history
    ADD CONSTRAINT task_assignment_history_company_id_actor_user_id_fkey FOREIGN KEY (company_id, actor_user_id) REFERENCES public.company_memberships(company_id, user_id);

ALTER TABLE ONLY public.task_assignment_history
    ADD CONSTRAINT task_assignment_history_company_id_previous_department_id_fkey FOREIGN KEY (company_id, previous_department_id) REFERENCES public.departments(company_id, id);

ALTER TABLE ONLY public.task_assignment_history
    ADD CONSTRAINT task_assignment_history_company_id_task_id_fkey FOREIGN KEY (company_id, task_id) REFERENCES public.tasks(company_id, id);

ALTER TABLE ONLY public.whatsapp_dashboard_events
    ADD CONSTRAINT whatsapp_dashboard_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.whatsapp_dashboard_sessions
    ADD CONSTRAINT whatsapp_dashboard_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

REVOKE ALL ON FUNCTION public.provision_company(owner_id uuid, owner_version integer, company_name text, company_description text, department_names text[], active boolean, preferred_prefix text) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.reject_task_assignment_history_mutation() FROM PUBLIC;
`;

export class CreateTmsBaseline1795055400036 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) {
      throw new DatabaseSafetyError(
        'Create the TMS baseline in a transaction.',
      );
    }
    if (await hasPublicSchemaObjects(runner)) {
      throw new DatabaseSafetyError(
        'The TMS baseline requires an empty public schema. Verify and reconcile existing installations separately.',
      );
    }
    await runner.query(`
      SET LOCAL search_path = pg_catalog;
      SET LOCAL default_tablespace = '';
      SET LOCAL default_table_access_method = heap;
      ${schema}
    `);
  }

  async down(): Promise<void> {
    throw new DatabaseSafetyError(
      'The TMS baseline cannot be reverted by dropping business objects.',
    );
  }
}
