import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { DailyTaskReportCode } from '../report/daily-task-report-data';
import type { SendResult } from './meta-whatsapp.client';
import type { WhatsAppInboundText } from './whatsapp-command-router.service';
import { recordShortcutEvent } from './whatsapp-task-shortcut-ledger';

type Query = Pick<EntityManager, 'query'>;
type ReportEvent = Pick<
  WhatsAppInboundText,
  'channel' | 'messageId' | 'number' | 'timestamp'
>;
export type ReportDeliveryScope = {
  companyId: string;
  ownerUserId: string;
  authVersion: number;
  code: DailyTaskReportCode;
  shopId: string | null;
};
export type ReportDeliveryClaim = {
  id: string;
  companyId: string;
  token: string;
  reportDate: string;
};

const purpose = 'daily-task-report';

function affectedOne(result: [unknown[], number], operation: string): boolean {
  const [rows, count] = result;
  if (count === 0 && rows?.length === 0) return false;
  if (count === 1 && rows?.length === 1) return true;
  throw new Error(`Report ledger ${operation} returned an unexpected result.`);
}

// Reserve both rows and acquire the lease inside the caller's transaction.
export async function claimReportDelivery(
  manager: Query,
  event: ReportEvent,
  { companyId, ownerUserId, authVersion, code, shopId }: ReportDeliveryScope,
  reportDate: string,
): Promise<ReportDeliveryClaim | undefined> {
  const scope = { purpose, code, shopId, authVersion };
  const participant = { companyId, ownerUserId, employeeId: null };
  let requestId = await recordShortcutEvent(
    manager,
    participant,
    event,
    'INBOUND_MESSAGE',
    { ...scope, reportDate },
  );
  if (requestId) {
    await manager.query(
      `INSERT INTO public.whatsapp_messages (
         company_id, provider_channel_id, direction, kind, state, outbound_intent_key,
         peer_number, owner_user_id, related_message_id, content)
       VALUES ($1, $2, 'OUTBOUND', 'REPLY', 'QUEUED', $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT (company_id, outbound_intent_key) WHERE direction = 'OUTBOUND' DO NOTHING`,
      [
        companyId,
        event.channel,
        `${purpose}:${requestId}`,
        event.number,
        ownerUserId,
        requestId,
        JSON.stringify({ ...scope, reportDate }),
      ],
    );
  } else {
    // A concurrent reservation may have committed while INSERT was waiting on its unique key.
    const [request]: { id: string }[] = await manager.query(
      `SELECT id FROM public.whatsapp_messages
       WHERE provider_channel_id = $1 AND inbound_event_key = $2 AND direction = 'INBOUND'
         AND kind = 'INBOUND_MESSAGE' AND state = 'PROCESSED'
         AND company_id = $3 AND owner_user_id = $4 AND peer_number = $5
         AND provider_occurred_at = $6 AND content @> $7::jsonb`,
      [
        event.channel,
        event.messageId,
        companyId,
        ownerUserId,
        event.number,
        new Date(event.timestamp),
        JSON.stringify(scope),
      ],
    );
    requestId = request?.id;
    if (!requestId) return;
  }

  const keys = [
    companyId,
    event.channel,
    `${purpose}:${requestId}`,
    ownerUserId,
    event.number,
    requestId,
    JSON.stringify(scope),
  ];
  const where = `company_id = $1 AND provider_channel_id = $2 AND outbound_intent_key = $3
       AND owner_user_id = $4 AND peer_number = $5 AND related_message_id = $6
       AND direction = 'OUTBOUND' AND kind = 'REPLY' AND content @> $7::jsonb`;
  // Once a document request may have reached Meta, a replay cannot safely send it again.
  await manager.query(
    `UPDATE public.whatsapp_messages SET state = 'UNCERTAIN', last_error_code = 'REPORT_SEND_LEASE_EXPIRED',
       lease_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
     WHERE ${where} AND state = 'SENDING' AND lease_until <= clock_timestamp()
       AND content->>'stage' = 'SENDING_DOCUMENT'`,
    keys,
  );

  const token = randomUUID();
  const result: [{ id: string; reportDate: string }[], number] =
    await manager.query(
      `UPDATE public.whatsapp_messages SET state = 'SENDING', lease_token = $8,
         lease_until = clock_timestamp() + interval '60 seconds', attempt_count = attempt_count + 1,
         content = (content - 'mediaId') || jsonb_build_object('stage', 'PREPARING'),
         updated_at = clock_timestamp()
       WHERE ${where}
         AND (state = 'QUEUED' OR (state = 'SENDING' AND lease_until <= clock_timestamp()
           AND content->>'stage' IN ('PREPARING', 'MEDIA_UPLOADED')))
       RETURNING id, content->>'reportDate' AS "reportDate"`,
      [...keys, token],
    );
  if (affectedOne(result, 'claim'))
    return { ...result[0][0], companyId, token };
}

const heldLease = `company_id = $1 AND id = $2 AND lease_token = $3
       AND direction = 'OUTBOUND' AND kind = 'REPLY' AND state = 'SENDING'
       AND content->>'purpose' = 'daily-task-report'`;

export async function recordReportMedia(
  db: Query,
  { companyId, id, token }: ReportDeliveryClaim,
  mediaId: string,
): Promise<boolean> {
  const result: [unknown[], number] = await db.query(
    `UPDATE public.whatsapp_messages
     SET content = content || jsonb_build_object('stage', 'MEDIA_UPLOADED', 'mediaId', $4::text),
       updated_at = clock_timestamp()
     WHERE ${heldLease} AND lease_until > clock_timestamp() AND content->>'stage' = 'PREPARING'
     RETURNING id`,
    [companyId, id, token, mediaId],
  );
  return affectedOne(result, 'record media');
}

export async function beginReportDocumentSend(
  db: Query,
  { companyId, id, token }: ReportDeliveryClaim,
): Promise<boolean> {
  const result: [unknown[], number] = await db.query(
    `UPDATE public.whatsapp_messages
     SET content = content || jsonb_build_object('stage', 'SENDING_DOCUMENT'),
       lease_until = clock_timestamp() + interval '60 seconds', updated_at = clock_timestamp()
     WHERE ${heldLease} AND lease_until > clock_timestamp()
       AND content->>'stage' = 'MEDIA_UPLOADED'
     RETURNING id`,
    [companyId, id, token],
  );
  return affectedOne(result, 'begin document send');
}

export async function finishReportDelivery(
  db: Query,
  { companyId, id, token }: ReportDeliveryClaim,
  result: SendResult,
): Promise<boolean> {
  const update: [unknown[], number] = await db.query(
    `UPDATE public.whatsapp_messages SET state = $4::public.wa_state, provider_message_id = $5, last_error_code = $6,
       lease_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
     WHERE ${heldLease} AND ($4::public.wa_state = 'FAILED' OR content->>'stage' = 'SENDING_DOCUMENT')
     RETURNING id`,
    [
      companyId,
      id,
      token,
      result.state,
      result.state === 'SUBMITTED' ? result.messageId : null,
      result.state === 'SUBMITTED' ? null : result.code,
    ],
  );
  return affectedOne(update, 'finish delivery');
}
