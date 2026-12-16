import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { type Actor, CoreService } from '../core/core.service';
import { readForwardCandidates } from '../task/task-forwarding';
import {
  reschedulesAvailable,
  effectiveAssignmentDue,
  unfrozenAssignment,
} from '../task/task-reschedule-visibility';
import { interactiveLabel } from './dashboard-interactive';
import { MetaWhatsappClient, type SendResult } from './meta-whatsapp.client';
import {
  buildSupervisorEmployeeList,
  supervisorAssignmentPurpose as purpose,
  supervisorListLifetimeMs,
  supervisorMaxListRows,
} from './whatsapp-supervisor-list';
import {
  shortcutActionPurpose,
  shortcutCommandPurpose,
  shortcutRejectionPurpose,
} from './whatsapp-task-shortcut-selection';

export const supervisorWindowEvidencePurpose = 'SUPERVISOR_SERVICE_WINDOW';
const unconfiguredChannel = 'unconfigured';
const windowUnconfirmed = 'RECIPIENT_WINDOW_UNCONFIRMED';
const metaWindowClosed = 'META_131047';
const dispatchConcurrency = 4;
const windowRetryLimit = 20;

const supervisorAssignment = `
  FROM public.task_assignments a
  JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
  JOIN public.companies c ON c.id = a.company_id AND c.is_active
  JOIN public.employees e ON e.company_id = a.company_id AND e.id = a.employee_id
    AND e.is_active AND e.whatsapp_number IS NOT NULL
  JOIN public.company_memberships m ON m.company_id = e.company_id AND m.employee_id = e.id
    AND m.role = 'SUPERVISOR' AND m.is_active
  JOIN public.users u ON u.id = m.user_id AND u.role = m.role AND u.is_active`;

const activeAssignment = `a.unassigned_at IS NULL AND a.status <> 'COMPLETED' AND t.status <> 'COMPLETED'
  AND (t.department_id IS NULL OR EXISTS (
    SELECT 1 FROM public.supervisor_departments sd
    JOIN public.departments d ON d.company_id = sd.company_id AND d.id = sd.department_id AND d.is_active
    WHERE sd.company_id = a.company_id AND sd.supervisor_user_id = u.id
      AND sd.department_id = t.department_id
  ))`;

const intentAssignment = `
  ${supervisorAssignment}
  JOIN public.whatsapp_messages n ON n.company_id = a.company_id AND n.assignment_id = a.id
    AND n.employee_id = a.employee_id AND n.peer_number = e.whatsapp_number`;

const queuedIntent = `a.company_id = $1 AND n.state = 'QUEUED'
  AND n.direction = 'OUTBOUND' AND n.kind = 'REPLY' AND n.content->>'purpose' = '${purpose}'
  AND n.provider_channel_id IN ($3, '${unconfiguredChannel}') AND ${activeAssignment}`;

const windowDeferred = `n.last_error_code IN ('${windowUnconfirmed}', '${metaWindowClosed}')`;

const qualifyingWindow = `msg.company_id = a.company_id AND msg.employee_id = e.id
  AND msg.provider_channel_id = $3 AND msg.peer_number = n.peer_number
  AND msg.direction = 'INBOUND' AND msg.state = 'PROCESSED'
  AND msg.owner_user_id IS NULL
  AND msg.provider_message_id LIKE 'wamid.%' AND msg.provider_message_id = msg.inbound_event_key
  AND msg.provider_occurred_at <= clock_timestamp()
  AND msg.provider_occurred_at > clock_timestamp() - interval '24 hours'
  AND (
    (msg.content->>'supervisorUserId' = u.id::text AND (
      (msg.kind = 'INBOUND_MESSAGE' AND msg.content->>'purpose' = '${supervisorWindowEvidencePurpose}')
      OR (msg.kind = 'INBOUND_ACTION' AND msg.content->>'purpose' IN ('SUPERVISOR_TASK_ACTION', 'SUPERVISOR_TASK_ACKNOWLEDGED'))
      OR (msg.kind = 'INBOUND_MESSAGE' AND msg.content->>'purpose' = '${shortcutCommandPurpose}')
      OR (msg.kind = 'INBOUND_ACTION' AND msg.content->>'purpose' = '${shortcutActionPurpose}')
      OR (msg.kind IN ('INBOUND_MESSAGE', 'INBOUND_ACTION') AND msg.content->>'purpose' = '${shortcutRejectionPurpose}')
    ))
    OR (msg.kind = 'INBOUND_MESSAGE' AND EXISTS (
      SELECT 1 FROM public.tasks original WHERE original.company_id = msg.company_id
        AND original.id = msg.task_id AND original.origin = 'WHATSAPP'
        AND original.origin_message_id = msg.id AND original.created_by_user_id = u.id
    ))
  )
  AND (n.last_error_code IS DISTINCT FROM '${metaWindowClosed}' OR msg.provider_occurred_at > (
    SELECT previous.provider_occurred_at FROM public.whatsapp_messages previous
    WHERE previous.company_id = n.company_id AND previous.id = n.related_message_id
  ))`;

type ClaimedNotification = {
  peerNumber: string;
  taskId: string;
  departmentId: string | null;
  supervisorId: string;
  authVersion: number;
  title: string;
  assignedBy: string;
  dueDate: string | null;
  windowExpiresAt: Date;
};

function configuredChannel() {
  const channel = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  return channel && /^\d{1,128}$/.test(channel) ? channel : undefined;
}

function messageField(value: string, max: number) {
  return interactiveLabel(value.replace(/[\u0000-\u001f\u007f]/g, ' '), max);
}

@Injectable()
export class SupervisorAssignmentNotifications {
  private readonly logger = new Logger(SupervisorAssignmentNotifications.name);

  constructor(
    private readonly core: CoreService,
    private readonly meta: MetaWhatsappClient,
  ) {}

  async enqueue(
    manager: EntityManager,
    companyId: string,
    actor: Actor,
    assignmentIds: string[],
  ): Promise<string[]> {
    if (actor.role !== 'ADMIN' || !assignmentIds.length) return [];
    const channel = configuredChannel();
    const reason = !channel
      ? 'WHATSAPP_CHANNEL_UNCONFIGURED'
      : process.env.TMS_DISABLE_WHATSAPP === 'true'
        ? 'DELIVERY_DISABLED'
        : windowUnconfirmed;
    const reschedules = await reschedulesAvailable(manager);
    const intents: { id: string }[] = await manager.query(
      `INSERT INTO public.whatsapp_messages (
         company_id, provider_channel_id, direction, kind, state, outbound_intent_key,
         peer_number, employee_id, task_id, assignment_id, content, last_error_code)
       SELECT a.company_id, $5, 'OUTBOUND', 'REPLY', 'QUEUED',
         'supervisor-assignment:' || a.id, e.whatsapp_number, e.id, t.id, a.id,
         jsonb_build_object('purpose', '${purpose}', 'title', t.title, 'assignedBy', $4::text,
           'dueDate', to_char(${reschedules ? effectiveAssignmentDue('a', 't') : 't.due_at'} AT TIME ZONE c.timezone, 'DD-MM-YYYY')), $6
       ${supervisorAssignment}
       WHERE a.company_id = $1 AND a.id = ANY($2::uuid[]) AND a.assigned_by_user_id = $3
         AND ${activeAssignment}
         ${reschedules ? `AND ${unfrozenAssignment('a')}` : ''}
       ON CONFLICT (company_id, outbound_intent_key) WHERE direction = 'OUTBOUND' DO NOTHING
       RETURNING id`,
      [
        companyId,
        assignmentIds,
        actor.id,
        actor.display_name,
        channel ?? unconfiguredChannel,
        reason,
      ],
    );
    return intents.map(({ id }) => id);
  }

  async dispatch(actor: Actor, companyId: string, intentIds: string[]) {
    const channel = configuredChannel();
    if (
      actor.role !== 'ADMIN' ||
      !channel ||
      process.env.TMS_DISABLE_WHATSAPP === 'true'
    )
      return;
    await this.dispatchBatch(actor, companyId, intentIds, channel);
  }

  async retryWindowDeferred(
    actor: Actor,
    companyId: string,
    evidenceId: string,
  ) {
    const channel = configuredChannel();
    if (
      actor.role !== 'SUPERVISOR' ||
      !channel ||
      process.env.TMS_DISABLE_WHATSAPP === 'true'
    )
      return;

    const intentIds = await this.core.scoped(
      actor,
      companyId,
      false,
      async (manager, scope) => {
        const reschedules = await reschedulesAvailable(manager);
        const rows: { id: string }[] = await manager.query(
          `SELECT n.id ${intentAssignment}
           JOIN public.whatsapp_messages msg ON msg.company_id = a.company_id AND msg.id = $2
           WHERE ${queuedIntent} AND u.id = $4 AND e.id = $5 AND ${windowDeferred}
             AND ${qualifyingWindow}
             ${reschedules ? `AND ${unfrozenAssignment('a')}` : ''}
           ORDER BY n.created_at, n.id LIMIT ${windowRetryLimit}`,
          [scope.companyId, evidenceId, channel, actor.id, scope.employeeId],
        );
        return rows.map(({ id }) => id);
      },
      { includeSupervisorDepartments: false },
    );
    await this.dispatchBatch(actor, companyId, intentIds, channel);
  }

  private async dispatchBatch(
    actor: Actor,
    companyId: string,
    intentIds: string[],
    channel: string,
  ) {
    for (let i = 0; i < intentIds.length; i += dispatchConcurrency) {
      const batch = intentIds.slice(i, i + dispatchConcurrency);
      await Promise.all(
        batch.map((intentId) =>
          this.dispatchOne(actor, companyId, intentId, channel).catch(() => {
            this.logger.warn({
              event:
                'Supervisor assignment WhatsApp dispatch could not be recorded',
              intentId,
            });
          }),
        ),
      );
    }
  }

  private async dispatchOne(
    actor: Actor,
    companyId: string,
    intentId: string,
    channel: string,
  ) {
    const leaseToken = randomUUID();
    const ownerOnly = actor.role === 'ADMIN';
    const prepared = await this.core.scoped(
      actor,
      companyId,
      ownerOnly,
      async (manager) => {
        const [claimed] = await this.claim(
          manager,
          companyId,
          intentId,
          channel,
          leaseToken,
          ownerOnly ? null : actor.id,
        );
        if (claimed) return this.prepareMessage(manager, companyId, claimed);
      },
      { includeSupervisorDepartments: false },
    );
    if (!prepared) return;
    const { claimed, body, page } = prepared;

    let result: SendResult | { state: 'QUEUED'; code: string };
    if (configuredChannel() !== channel) {
      result = { state: 'QUEUED', code: 'WHATSAPP_CHANNEL_CHANGED' };
    } else if (Date.now() >= claimed.windowExpiresAt.getTime()) {
      result = { state: 'QUEUED', code: windowUnconfirmed };
    } else {
      try {
        result = page
          ? await this.meta.sendInteractive(claimed.peerNumber, page.list)
          : await this.meta.sendText(claimed.peerNumber, body);
      } catch {
        result = { state: 'UNCERTAIN', code: 'META_TRANSPORT_ERROR' };
      }
    }

    const providerMessageId =
      result.state === 'SUBMITTED' ? result.messageId : null;
    const errorCode = result.state === 'SUBMITTED' ? null : result.code;
    const state =
      result.state === 'FAILED' && errorCode === metaWindowClosed
        ? 'QUEUED'
        : result.state;
    await this.core.scoped(
      actor,
      companyId,
      ownerOnly,
      (manager) =>
        manager.query(
          `UPDATE public.whatsapp_messages
         SET state = $4, provider_message_id = $5, last_error_code = $6,
           content = content || $7::jsonb,
           lease_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
         WHERE company_id = $1 AND id = $2 AND state = 'SENDING' AND lease_token = $3`,
          [
            companyId,
            intentId,
            leaseToken,
            state,
            providerMessageId,
            errorCode,
            JSON.stringify(
              result.state === 'SUBMITTED' ? (page?.selection ?? {}) : {},
            ),
          ],
        ),
      { includeSupervisorDepartments: false },
    );
    if (errorCode) {
      this.logger.warn({
        event: 'Supervisor assignment WhatsApp send did not submit',
        intentId,
        state,
        code: errorCode,
      });
    }
  }

  private async prepareMessage(
    manager: EntityManager,
    companyId: string,
    claimed: ClaimedNotification,
  ) {
    const { taskId, departmentId, supervisorId, authVersion } = claimed;
    const body = [
      '*NEW TASK*',
      `*Task: ${messageField(claimed.title, 255)}*`,
      `Assigned by: ${messageField(claimed.assignedBy, 120)}`,
      `Due date: ${claimed.dueDate ?? 'Not set'}`,
    ].join('\n');
    if (departmentId) {
      const candidates = await readForwardCandidates(
        manager,
        companyId,
        taskId,
        departmentId,
        { limit: supervisorMaxListRows, offset: 0 },
      );
      if (candidates.items.length) {
        const page = buildSupervisorEmployeeList({
          ...candidates,
          offset: 0,
          body,
          selection: {
            departmentId,
            supervisorId,
            authVersion,
            expiresAt: Date.now() + supervisorListLifetimeMs,
          },
        });
        return { claimed, body, page };
      }
    }
    return {
      claimed,
      body: `${body}\n\nNo eligible employees are currently available for forwarding.`,
    };
  }

  private async claim(
    manager: EntityManager,
    companyId: string,
    intentId: string,
    channel: string,
    leaseToken: string,
    recipientUserId: string | null,
  ): Promise<ClaimedNotification[]> {
    const reschedules = await reschedulesAvailable(manager);
    // Accept explicit webhook evidence and provider-stamped task command rows.
    // A SENDING row is never reclaimed: the provider may already have accepted it.
    return manager.query(
      `WITH eligible AS (
         SELECT n.id, n.attempt_count, t.department_id, u.id AS supervisor_id,
           u.auth_version, incoming.id AS evidence_id,
           to_char(${reschedules ? effectiveAssignmentDue('a', 't') : 't.due_at'} AT TIME ZONE c.timezone, 'DD-MM-YYYY') AS due_date,
           incoming.provider_occurred_at + interval '24 hours' AS window_expires_at
         ${intentAssignment}
         JOIN LATERAL (
           SELECT msg.id, msg.provider_occurred_at FROM public.whatsapp_messages msg
           WHERE ${qualifyingWindow}
           ORDER BY msg.provider_occurred_at DESC, msg.id LIMIT 1
         ) incoming ON true
         WHERE ${queuedIntent} AND n.id = $2
           ${reschedules ? `AND ${unfrozenAssignment('a')}` : ''}
           AND ($5::uuid IS NULL OR (u.id = $5 AND ${windowDeferred}))
       ), claimed AS (
         UPDATE public.whatsapp_messages n
         SET state = 'SENDING', provider_channel_id = $3, related_message_id = eligible.evidence_id,
           lease_token = $4, lease_until = clock_timestamp() + interval '1 minute',
           attempt_count = n.attempt_count + 1, last_error_code = NULL, updated_at = clock_timestamp()
         FROM eligible WHERE n.company_id = $1 AND n.id = eligible.id AND n.state = 'QUEUED'
           AND n.attempt_count = eligible.attempt_count
         RETURNING n.peer_number AS "peerNumber", n.task_id AS "taskId",
           eligible.department_id AS "departmentId", eligible.supervisor_id AS "supervisorId",
           eligible.auth_version AS "authVersion", n.content->>'title' AS title,
           n.content->>'assignedBy' AS "assignedBy", eligible.due_date AS "dueDate",
           eligible.window_expires_at AS "windowExpiresAt"
       ) SELECT * FROM claimed`,
      [companyId, intentId, channel, leaseToken, recipientUserId],
    );
  }
}
