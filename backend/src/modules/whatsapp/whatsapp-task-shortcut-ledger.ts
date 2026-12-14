import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { SendResult } from './meta-whatsapp.client';
import type { ShortcutCode } from './whatsapp-task-shortcut.types';
import {
  shortcutActionPurpose,
  shortcutCommandPurpose,
  shortcutListPurpose,
  shortcutRejectionPurpose,
  shortcutReplyPurpose,
  type ShortcutActorBinding,
  type ShortcutEvent,
  type ShortcutPayload,
  type ShortcutSelection,
} from './whatsapp-task-shortcut-selection';

type Query = Pick<EntityManager, 'query'>;
export type ShortcutEventKind = 'INBOUND_MESSAGE' | 'INBOUND_ACTION';
export type ShortcutParticipant = {
  companyId: string;
  employeeId: string | null;
  ownerUserId: string | null;
};
type ShortcutPrompt = ShortcutParticipant & { commandId: string };
export type ShortcutDelivery = { id: string; companyId: string };
type ReplyMetadata = {
  taskId?: string;
  actor?: ShortcutActorBinding;
  listScope?: { code: ShortcutCode | null; placements: string[] };
};
type ClaimedReply = Omit<ReplyMetadata, 'taskId'> & {
  token: string;
  payload: ShortcutPayload;
  notAfter: number;
};

export async function recordShortcutEvent(
  manager: Query,
  participant: ShortcutParticipant,
  event: ShortcutEvent,
  kind: ShortcutEventKind,
  content: Record<string, unknown>,
  commandId: string | null = null,
) {
  const [row]: { id: string }[] = await manager.query(
    `INSERT INTO public.whatsapp_messages (
       company_id, provider_channel_id, direction, kind, state, provider_message_id,
       inbound_event_key, peer_number, employee_id, owner_user_id, provider_occurred_at,
       related_message_id, content)
     VALUES ($1, $2, 'INBOUND', $3, 'PROCESSED', $4, $4, $5, $6, $7, $8, $9, $10::jsonb)
     ON CONFLICT (provider_channel_id, inbound_event_key) WHERE direction = 'INBOUND' DO NOTHING
     RETURNING id`,
    [
      participant.companyId,
      event.channel,
      kind,
      event.messageId,
      event.number,
      participant.employeeId,
      participant.ownerUserId,
      new Date(event.timestamp),
      commandId,
      JSON.stringify(content),
    ],
  );
  return row?.id;
}

export async function queueShortcutReply(
  manager: Query,
  participant: ShortcutParticipant,
  event: ShortcutEvent,
  eventId: string,
  payload: ShortcutPayload,
  notAfter: number,
  metadata: ReplyMetadata = {},
): Promise<ShortcutDelivery | undefined> {
  const [row]: { id: string }[] = await manager.query(
    `INSERT INTO public.whatsapp_messages (
       company_id, provider_channel_id, direction, kind, state, outbound_intent_key,
       peer_number, employee_id, owner_user_id, related_message_id, task_id, content)
     VALUES ($1, $2, 'OUTBOUND', 'REPLY', 'QUEUED', $3, $4, $5, $6, $7, $8, $9::jsonb)
     ON CONFLICT (company_id, outbound_intent_key) WHERE direction = 'OUTBOUND' DO NOTHING
     RETURNING id`,
    [
      participant.companyId,
      event.channel,
      `task-shortcut:${eventId}`,
      event.number,
      participant.employeeId,
      participant.ownerUserId,
      eventId,
      metadata.taskId ?? null,
      JSON.stringify({
        purpose: 'list' in payload ? shortcutListPurpose : shortcutReplyPurpose,
        payload,
        notAfter,
        actor: metadata.actor,
        listScope: metadata.listScope,
      }),
    ],
  );
  if (row) return { id: row.id, companyId: participant.companyId };
}

export async function findShortcutPrompt(db: Query, event: ShortcutSelection) {
  const [row]: ShortcutPrompt[] = await db.query(
    `SELECT company_id AS "companyId", employee_id AS "employeeId", owner_user_id AS "ownerUserId",
       related_message_id AS "commandId"
     FROM public.whatsapp_messages
     WHERE provider_channel_id = $1 AND provider_message_id = $2 AND peer_number = $3
       AND direction = 'OUTBOUND' AND kind = 'REPLY' AND state = 'SUBMITTED'
       AND content->>'purpose' = $4 AND related_message_id IS NOT NULL`,
    [event.channel, event.contextId, event.number, shortcutListPurpose],
  );
  return row;
}

export async function lockShortcutCommand(
  manager: Query,
  event: ShortcutSelection,
  prompt: ShortcutPrompt,
) {
  const [row]: { id: string; content: unknown; taskId: string | null }[] =
    await manager.query(
      `SELECT src.id, src.content, src.task_id AS "taskId"
     FROM public.whatsapp_messages src
     JOIN public.whatsapp_messages menu ON menu.company_id = src.company_id AND menu.related_message_id = src.id
       AND menu.provider_channel_id = src.provider_channel_id AND menu.peer_number = src.peer_number
       AND menu.employee_id IS NOT DISTINCT FROM src.employee_id
       AND menu.owner_user_id IS NOT DISTINCT FROM src.owner_user_id
     WHERE src.company_id = $1 AND src.id = $2 AND src.provider_channel_id = $3 AND src.peer_number = $4
       AND src.direction = 'INBOUND' AND src.kind = 'INBOUND_MESSAGE' AND src.state = 'PROCESSED'
       AND src.provider_message_id = src.inbound_event_key AND src.provider_occurred_at IS NOT NULL
       AND src.content->>'purpose' = $5
       AND menu.direction = 'OUTBOUND' AND menu.kind = 'REPLY' AND menu.state = 'SUBMITTED'
       AND menu.provider_message_id = $6 AND menu.content->>'purpose' = $7
     FOR UPDATE OF src`,
      [
        prompt.companyId,
        prompt.commandId,
        event.channel,
        event.number,
        shortcutCommandPurpose,
        event.contextId,
        shortcutListPurpose,
      ],
    );
  return row;
}

export async function linkShortcutTask(
  manager: Query,
  companyId: string,
  commandId: string,
  taskId: string,
) {
  // The PostgreSQL runner returns [rows, rowCount] for a plain UPDATE.
  const [rows, affected]: [{ id: string }[], number] = await manager.query(
    `UPDATE public.whatsapp_messages SET task_id = $3,
       content = jsonb_set(content, '{status}', '"CONSUMED"'::jsonb), updated_at = clock_timestamp()
     WHERE company_id = $1 AND id = $2 AND direction = 'INBOUND' AND task_id IS NULL RETURNING id`,
    [companyId, commandId, taskId],
  );
  if (affected !== 1 || rows?.length !== 1)
    throw new Error('Shortcut event could not be linked to its task.');
}

export async function shortcutReplay(db: Query, event: ShortcutEvent) {
  const [row]: {
    companyId: string;
    deliveryId: string | null;
    taskId: string | null;
    actor: ShortcutActorBinding | null;
  }[] = await db.query(
    `SELECT src.company_id AS "companyId", reply.id AS "deliveryId", src.task_id AS "taskId",
         src.content->'actor' AS actor
     FROM public.whatsapp_messages src
     LEFT JOIN public.whatsapp_messages reply ON reply.company_id = src.company_id
       AND reply.outbound_intent_key = 'task-shortcut:' || src.id::text AND reply.direction = 'OUTBOUND'
       AND reply.state IN ('QUEUED', 'SENDING')
     WHERE src.provider_channel_id = $1 AND src.inbound_event_key = $2
       AND src.peer_number = $3 AND src.direction = 'INBOUND'
       AND src.provider_message_id = $2 AND src.provider_occurred_at = $4
       AND src.content->>'purpose' = ANY($5::text[])`,
    [
      event.channel,
      event.messageId,
      event.number,
      new Date(event.timestamp),
      [shortcutCommandPurpose, shortcutActionPurpose, shortcutRejectionPurpose],
    ],
  );
  return row;
}

export async function claimShortcutReply(
  manager: Query,
  event: ShortcutEvent,
  delivery: ShortcutDelivery,
): Promise<ClaimedReply | undefined> {
  const keys = [
    delivery.companyId,
    delivery.id,
    event.channel,
    event.number,
    [shortcutListPurpose, shortcutReplyPurpose],
  ];
  const where = `company_id = $1 AND id = $2 AND provider_channel_id = $3 AND peer_number = $4
       AND direction = 'OUTBOUND' AND kind = 'REPLY' AND content->>'purpose' = ANY($5::text[])`;
  // A timed-out lease may have reached Meta. Mark it uncertain and leave it unretried.
  await manager.query(
    `UPDATE public.whatsapp_messages SET state = 'UNCERTAIN', last_error_code = 'SEND_LEASE_EXPIRED',
       lease_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
     WHERE ${where} AND state = 'SENDING' AND lease_until <= clock_timestamp()`,
    keys,
  );
  const token = randomUUID();
  const [rows, affected]: [{ content: Omit<ClaimedReply, 'token'> }[], number] =
    await manager.query(
      `UPDATE public.whatsapp_messages SET state = 'SENDING', lease_token = $6,
       lease_until = clock_timestamp() + interval '60 seconds', attempt_count = attempt_count + 1,
       updated_at = clock_timestamp()
     WHERE ${where} AND state = 'QUEUED' RETURNING content`,
      [...keys, token],
    );
  if (affected === 0 && rows?.length === 0) return;
  if (affected !== 1 || rows?.length !== 1)
    throw new Error(
      'Shortcut reply claim returned an unexpected update result.',
    );
  return { token, ...rows[0].content };
}

export async function finishShortcutReply(
  db: Query,
  delivery: ShortcutDelivery,
  token: string,
  result: SendResult,
) {
  await db.query(
    `UPDATE public.whatsapp_messages SET state = $4, provider_message_id = $5, last_error_code = $6,
       lease_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
     WHERE company_id = $1 AND id = $2 AND lease_token = $3 AND state = 'SENDING'`,
    [
      delivery.companyId,
      delivery.id,
      token,
      result.state,
      result.state === 'SUBMITTED' ? result.messageId : null,
      result.state === 'SUBMITTED' ? null : result.code,
    ],
  );
}

// A candidate token can justify deferring an acknowledgement while the list
// is being published. It cannot authorize a selection without the provider ID.
export async function hasPublishingShortcutPrompt(
  db: Query,
  event: ShortcutSelection,
  actor: Pick<ShortcutActorBinding, 'userId' | 'role' | 'authVersion'>,
  companyIds: string[],
) {
  const [row]: { publishing: boolean }[] = await db.query(
    `SELECT EXISTS (
       SELECT 1 FROM public.whatsapp_messages src
       JOIN public.whatsapp_messages menu ON menu.company_id = src.company_id
         AND menu.related_message_id = src.id
         AND menu.provider_channel_id = src.provider_channel_id AND menu.peer_number = src.peer_number
         AND menu.employee_id IS NOT DISTINCT FROM src.employee_id
         AND menu.owner_user_id IS NOT DISTINCT FROM src.owner_user_id
       WHERE src.company_id = ANY($1::uuid[]) AND src.provider_channel_id = $2 AND src.peer_number = $3
         AND src.direction = 'INBOUND' AND src.kind = 'INBOUND_MESSAGE' AND src.state = 'PROCESSED'
         AND src.task_id IS NULL AND src.created_at >= clock_timestamp() - interval '16 minutes'
         AND src.content->>'purpose' = $4 AND src.content->>'status' = 'PENDING'
         AND src.content->'actor' @> $5::jsonb AND src.content->'offers' @> $6::jsonb
         AND jsonb_typeof(src.content->'expiresAt') = 'number'
         AND src.content->'expiresAt' > to_jsonb($7::bigint)
         AND menu.direction = 'OUTBOUND' AND menu.kind = 'REPLY' AND menu.state = 'SENDING'
         AND menu.lease_until > clock_timestamp() AND menu.provider_message_id IS NULL
         AND menu.content->>'purpose' = $8
     ) AS publishing`,
    [
      companyIds,
      event.channel,
      event.number,
      shortcutCommandPurpose,
      JSON.stringify(actor),
      JSON.stringify([{ id: event.replyId }]),
      Date.now(),
      shortcutListPurpose,
    ],
  );
  return row?.publishing === true;
}

export async function replacePendingShortcuts(
  manager: Query,
  sender: ShortcutParticipant,
  event: ShortcutEvent,
  actor: ShortcutActorBinding,
  intentKey: string,
  commandId: string,
) {
  // Serialize exact retries together. The UPDATE's row locks also serialize
  // replacement against a selection already locking the previous command.
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    JSON.stringify([
      shortcutCommandPurpose,
      sender.companyId,
      event.channel,
      event.number,
      actor.userId,
      intentKey,
    ]),
  ]);
  await manager.query(
    `WITH replaced AS (
       UPDATE public.whatsapp_messages src
       SET content = jsonb_set(src.content, '{status}', '"SUPERSEDED"'::jsonb), updated_at = clock_timestamp()
       WHERE src.company_id = $1 AND src.provider_channel_id = $2 AND src.peer_number = $3
         AND src.direction = 'INBOUND' AND src.kind = 'INBOUND_MESSAGE' AND src.state = 'PROCESSED'
         AND src.id <> $4 AND src.task_id IS NULL AND src.created_at >= clock_timestamp() - interval '16 minutes'
         AND src.content->>'purpose' = $5 AND src.content->>'intentKey' = $6
         AND src.content->'actor' = $7::jsonb AND src.content->>'status' = 'PENDING'
         AND jsonb_typeof(src.content->'expiresAt') = 'number'
         AND src.content->'expiresAt' > to_jsonb($8::bigint)
       RETURNING src.id
     )
     UPDATE public.whatsapp_messages menu
     SET state = 'SUPPRESSED', last_error_code = 'SHORTCUT_REPLACED', updated_at = clock_timestamp()
     FROM replaced
     WHERE menu.company_id = $1 AND menu.related_message_id = replaced.id
       AND menu.direction = 'OUTBOUND' AND menu.kind = 'REPLY' AND menu.state = 'QUEUED'
       AND menu.content->>'purpose' = $9`,
    [
      sender.companyId,
      event.channel,
      event.number,
      commandId,
      shortcutCommandPurpose,
      intentKey,
      JSON.stringify(actor),
      Date.now(),
      shortcutListPurpose,
    ],
  );
}
