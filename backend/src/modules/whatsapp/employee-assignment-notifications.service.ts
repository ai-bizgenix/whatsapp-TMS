import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { type Actor, CoreService, type WorkScope } from '../core/core.service';
import { employeeInCompanyDepartment } from '../core/supervisor-scope';
import {
  effectiveAssignmentDue,
  reschedulesAvailable,
  unfrozenAssignment,
} from '../task/task-reschedule-visibility';
import {
  employeeAssignmentText,
  getEmployeeAssignmentTemplate,
} from './employee-assignment-template';
import { MetaWhatsappClient, type SendResult } from './meta-whatsapp.client';

const purpose = 'EMPLOYEE_TASK_ASSIGNED';
const unconfiguredChannel = 'unconfigured';
const recipientIneligible = 'EMPLOYEE_RECIPIENT_INELIGIBLE';
const dispatchConcurrency = 4;

const activeRecipient = `e.is_active AND m.role = 'EMPLOYEE' AND m.is_active AND u.is_active
  AND (t.department_id IS NULL OR EXISTS (
    SELECT 1 FROM public.departments d
    WHERE d.company_id = a.company_id AND d.id = t.department_id AND d.is_active
      AND ${employeeInCompanyDepartment('e', 'd.id')}
  ))`;

// The assignment already identifies the company-local Employee; the inbound
// TASK flow uses the same roster membership and registered number after name lookup.
const employeeAssignment = `
  FROM public.task_assignments a
  JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
  JOIN public.companies c ON c.id = a.company_id AND c.is_active
  JOIN public.employees e ON e.company_id = a.company_id AND e.id = a.employee_id
  LEFT JOIN public.company_memberships m ON m.company_id = e.company_id AND m.employee_id = e.id
  LEFT JOIN public.users u ON u.id = m.user_id AND u.role = m.role`;

type QueuedNotification = {
  state: 'QUEUED' | 'SENDING';
  leaseExpired: boolean;
  storedChannel: string;
  peerNumber: string;
  employeeName: string | null;
  departmentId: string | null;
  title: string;
  assignedBy: string;
  dueDate: string | null;
  recipientEligible: boolean;
};

function configuredChannel() {
  const channel = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  return channel && /^\d{1,128}$/.test(channel) ? channel : undefined;
}

function settings(channel: string | undefined) {
  const template = channel && getEmployeeAssignmentTemplate(channel);
  if (!channel || !template)
    return { reason: 'WHATSAPP_CHANNEL_UNCONFIGURED' } as const;
  if (process.env.TMS_DISABLE_WHATSAPP === 'true')
    return { reason: 'DELIVERY_DISABLED' } as const;
  return { channel, template } as const;
}

@Injectable()
export class EmployeeAssignmentNotifications {
  private readonly logger = new Logger(EmployeeAssignmentNotifications.name);

  constructor(
    private readonly core: CoreService,
    private readonly meta: MetaWhatsappClient,
  ) {}

  async enqueue(
    manager: EntityManager,
    companyId: string,
    actor: Actor,
    assignmentIds: string[],
    assignedBy = actor.display_name,
  ): Promise<string[]> {
    if (actor.role === 'EMPLOYEE' || !assignmentIds.length) return [];
    const reschedules = await reschedulesAvailable(manager);
    const channel = configuredChannel();
    const delivery = settings(channel);
    const intents: {
      id: string | null;
      missingPhoneAssignmentId: string | null;
    }[] = await manager.query(
      `WITH assignments AS (
           SELECT a.company_id, a.id AS assignment_id, t.id AS task_id, e.id AS employee_id,
             e.whatsapp_number AS peer_number, t.title,
             to_char(${reschedules ? effectiveAssignmentDue('a', 't') : 't.due_at'} AT TIME ZONE c.timezone, 'DD-MM-YYYY') AS due_date,
             (${activeRecipient}) AS recipient_eligible
           ${employeeAssignment}
           WHERE a.company_id = $1 AND a.id = ANY($2::uuid[]) AND a.assigned_by_user_id = $3
             AND a.unassigned_at IS NULL AND a.status <> 'COMPLETED' AND t.status <> 'COMPLETED'
             ${reschedules ? `AND ${unfrozenAssignment('a')}` : ''}
             AND (m.role = 'EMPLOYEE' OR m.role IS NULL)
         ), inserted AS (
           INSERT INTO public.whatsapp_messages (
             company_id, provider_channel_id, direction, kind, state, outbound_intent_key,
             peer_number, employee_id, task_id, assignment_id, content, last_error_code)
           SELECT company_id, $5, 'OUTBOUND', 'REPLY', 'QUEUED',
             'employee-assignment:' || assignment_id, peer_number, employee_id, task_id, assignment_id,
             jsonb_build_object('purpose', '${purpose}', 'title', title, 'assignedBy', $4::text, 'dueDate', due_date),
             CASE WHEN recipient_eligible THEN $6::text ELSE '${recipientIneligible}' END
           FROM assignments WHERE peer_number IS NOT NULL
           ON CONFLICT (company_id, outbound_intent_key) WHERE direction = 'OUTBOUND' DO NOTHING
           RETURNING id
         ) SELECT id, NULL::uuid AS "missingPhoneAssignmentId" FROM inserted
         UNION ALL SELECT NULL::uuid, assignment_id FROM assignments WHERE peer_number IS NULL`,
      [
        companyId,
        assignmentIds,
        actor.id,
        assignedBy,
        channel ?? unconfiguredChannel,
        'reason' in delivery ? delivery.reason : null,
      ],
    );
    const missingPhoneAssignments = intents.flatMap(
      ({ missingPhoneAssignmentId }) =>
        missingPhoneAssignmentId ? [missingPhoneAssignmentId] : [],
    );
    if (missingPhoneAssignments.length)
      this.logger.warn({
        event:
          'Employee assignment WhatsApp intent requires a registered number',
        companyId,
        assignmentIds: missingPhoneAssignments,
        code: 'WHATSAPP_NUMBER_MISSING',
      });
    return intents.flatMap(({ id }) => (id === null ? [] : [id]));
  }

  async dispatch(actor: Actor, companyId: string, intentIds: string[]) {
    if (actor.role === 'EMPLOYEE') return;
    for (let i = 0; i < intentIds.length; i += dispatchConcurrency) {
      const batch = intentIds.slice(i, i + dispatchConcurrency);
      await Promise.all(
        batch.map((intentId) =>
          this.dispatchOne(actor, companyId, intentId).catch(() => {
            this.logger.warn({
              event:
                'Employee assignment WhatsApp dispatch could not be recorded',
              intentId,
            });
          }),
        ),
      );
    }
  }

  private async dispatchOne(actor: Actor, companyId: string, intentId: string) {
    const leaseToken = randomUUID();
    const claimed = await this.core.scoped(
      actor,
      companyId,
      false,
      (manager, scope) =>
        this.claim(manager, actor, scope, intentId, leaseToken),
    );
    if (!claimed) return;

    const { peerNumber, employeeName, title, assignedBy, dueDate, channel } =
      claimed;
    const delivery = settings(configuredChannel());
    let result: SendResult | { state: 'QUEUED'; code: string };
    if ('reason' in delivery) {
      result = { state: 'QUEUED', code: delivery.reason };
    } else if (delivery.channel !== channel) {
      result = { state: 'QUEUED', code: 'WHATSAPP_CHANNEL_CHANGED' };
    } else {
      try {
        result = await this.meta.sendEmployeeAssignment(
          peerNumber,
          delivery.template,
          {
            employeeName,
            title,
            assignedBy,
            dueDate: dueDate ?? 'No due date',
          },
        );
      } catch {
        result = { state: 'UNCERTAIN', code: 'META_TRANSPORT_ERROR' };
      }
    }

    const providerMessageId =
      result.state === 'SUBMITTED' ? result.messageId : null;
    const errorCode = result.state === 'SUBMITTED' ? null : result.code;
    // The client can reject configuration before contacting Meta. Those are safe to defer.
    const state =
      result.state === 'FAILED' &&
      [
        'GRAPH_NOT_CONFIGURED',
        'DELIVERY_DISABLED',
        'EMPLOYEE_TEMPLATE_CHANNEL_CHANGED',
      ].includes(errorCode ?? '')
        ? 'QUEUED'
        : result.state;
    await this.core.scoped(actor, companyId, false, (manager) =>
      manager.query(
        `UPDATE public.whatsapp_messages
         SET state = $4, provider_message_id = $5, last_error_code = $6,
           lease_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
         WHERE company_id = $1 AND id = $2 AND state = 'SENDING' AND lease_token = $3`,
        [companyId, intentId, leaseToken, state, providerMessageId, errorCode],
      ),
    );
    if (errorCode)
      this.logger.warn({
        event: 'Employee assignment WhatsApp send did not submit',
        intentId,
        state,
        code: errorCode,
      });
  }

  private async claim(
    manager: EntityManager,
    actor: Actor,
    scope: WorkScope,
    intentId: string,
    leaseToken: string,
  ) {
    const reschedules = await reschedulesAvailable(manager);
    const [queued]: QueuedNotification[] = await manager.query(
      `SELECT n.state, n.lease_until <= clock_timestamp() AS "leaseExpired",
         n.provider_channel_id AS "storedChannel", n.peer_number AS "peerNumber",
         e.name AS "employeeName", t.department_id AS "departmentId",
         n.content->>'title' AS title, n.content->>'assignedBy' AS "assignedBy",
         to_char(${reschedules ? effectiveAssignmentDue('a', 't') : 't.due_at'} AT TIME ZONE c.timezone, 'DD-MM-YYYY') AS "dueDate",
         (a.unassigned_at IS NULL AND a.status <> 'COMPLETED' AND t.status <> 'COMPLETED'
           ${reschedules ? `AND ${unfrozenAssignment('a')}` : ''}
           AND e.whatsapp_number = n.peer_number AND ${activeRecipient}) AS "recipientEligible"
       ${employeeAssignment}
       JOIN public.whatsapp_messages n ON n.company_id = a.company_id AND n.assignment_id = a.id
         AND n.task_id = t.id AND n.employee_id = e.id
       WHERE n.company_id = $1 AND n.id = $2 AND a.assigned_by_user_id = $3
         AND n.direction = 'OUTBOUND' AND n.kind = 'REPLY' AND n.content->>'purpose' = '${purpose}'
         AND n.state IN ('QUEUED', 'SENDING')
       FOR UPDATE OF n`,
      [scope.companyId, intentId, actor.id],
    );
    if (!queued) return;
    if (queued.state === 'SENDING') {
      // An interrupted sender may have reached Meta. Expiry requires reconciliation, never a resend.
      if (queued.leaseExpired)
        await manager.query(
          `UPDATE public.whatsapp_messages
           SET state = 'UNCERTAIN', last_error_code = 'SEND_LEASE_EXPIRED',
             lease_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
           WHERE company_id = $1 AND id = $2 AND state = 'SENDING'`,
          [scope.companyId, intentId],
        );
      return;
    }

    const delivery = settings(configuredChannel());
    const managedDepartment =
      actor.role !== 'SUPERVISOR' ||
      (!!queued.departmentId &&
        scope.supervisorDepartmentIds?.includes(queued.departmentId));
    const employeeName = employeeAssignmentText(queued.employeeName);
    const reason =
      !queued.recipientEligible || !managedDepartment
        ? recipientIneligible
        : 'reason' in delivery
          ? delivery.reason
          : queued.storedChannel !== unconfiguredChannel &&
              queued.storedChannel !== delivery.channel
            ? 'WHATSAPP_CHANNEL_CHANGED'
            : !employeeName
              ? 'EMPLOYEE_NAME_MISSING'
              : undefined;
    if (reason) {
      await manager.query(
        `UPDATE public.whatsapp_messages SET last_error_code = $3, updated_at = clock_timestamp()
         WHERE company_id = $1 AND id = $2 AND state = 'QUEUED' AND last_error_code IS DISTINCT FROM $3`,
        [scope.companyId, intentId, reason],
      );
      return;
    }
    if ('reason' in delivery) return;
    await manager.query(
      `UPDATE public.whatsapp_messages
       SET state = 'SENDING', provider_channel_id = $3,
         lease_token = $4, lease_until = clock_timestamp() + interval '1 minute',
         attempt_count = attempt_count + 1, last_error_code = NULL, updated_at = clock_timestamp()
       WHERE company_id = $1 AND id = $2 AND state = 'QUEUED'`,
      [scope.companyId, intentId, delivery.channel, leaseToken],
    );
    return { ...queued, employeeName, channel: delivery.channel };
  }
}
