import { HttpException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { type Actor, CoreService, type WorkScope } from '../core/core.service';
import { adminTaskAssignment } from '../task/task-forwarding';
import { TaskService } from '../task/task.service';
import type { DashboardInteractive } from './dashboard-interactive';
import { EmployeeAssignmentNotifications } from './employee-assignment-notifications.service';
import { MetaWhatsappClient, type SendResult } from './meta-whatsapp.client';
import { customerServiceWindowMs } from './notification-window-tracker';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import {
  buildSupervisorEmployeeList,
  supervisorAssignmentPurpose,
  supervisorEmployeeListPurpose,
  supervisorEmployeePageSize,
  type SupervisorOffer,
  type SupervisorSelectionContext,
} from './whatsapp-supervisor-list';

export type SupervisorActionReply = {
  channel: string;
  messageId: string;
  number: string;
  timestamp: number;
  replyId: string;
  contextId: string;
  replyType: 'list_reply';
};

const actionPurpose = 'SUPERVISOR_TASK_ACTION';
const unavailable =
  'This task action is unavailable. Open the task in TMS for details.';
const expiredList =
  'This employee list has expired or changed. Open the task in TMS to forward it.';

type ActionContext = {
  id: string;
  notificationId: string;
  taskId: string;
  assignmentId: string;
  content: Partial<SupervisorSelectionContext>;
};

type SelectionList = Extract<DashboardInteractive, { type: 'list' }>;
type Response =
  | string
  | { list: SelectionList; selection: SupervisorSelectionContext };
type PreparedResponse = { id: string; lease: string; response: Response };

function canReply(event: SupervisorActionReply) {
  const age = Date.now() - event.timestamp;
  return (
    event.channel === process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() &&
    age >= -60_000 &&
    age < customerServiceWindowMs
  );
}

@Injectable()
export class WhatsAppSupervisorActionsService {
  private readonly logger = new Logger(WhatsAppSupervisorActionsService.name);

  constructor(
    private readonly core: CoreService,
    private readonly access: WhatsAppDashboardAccessService,
    private readonly tasks: TaskService,
    private readonly meta: MetaWhatsappClient,
    private readonly employeeAssignments: EmployeeAssignmentNotifications,
  ) {}

  async receive(event: SupervisorActionReply) {
    if (
      event.replyType !== 'list_reply' ||
      !event.contextId ||
      !canReply(event)
    )
      return;

    try {
      const { actor, memberships } = await this.access.resolve(event.number);
      if (actor.role !== 'SUPERVISOR') return;

      // A context can select a company only from the sender's current TMS memberships.
      const [owner]: { companyId: string }[] = await (
        await this.core.db()
      ).query(
        `SELECT company_id AS "companyId" FROM public.whatsapp_messages
         WHERE provider_channel_id = $1 AND provider_message_id = $2 AND peer_number = $3
           AND company_id = ANY($4::uuid[]) AND direction = 'OUTBOUND' AND kind = 'REPLY'
           AND state = 'SUBMITTED' AND content->>'purpose' IN ('${supervisorAssignmentPurpose}', '${supervisorEmployeeListPurpose}')`,
        [
          event.channel,
          event.contextId,
          event.number,
          memberships.map(({ companyId }) => companyId),
        ],
      );
      if (!owner) return;

      const prepared = await this.core.scoped(
        actor,
        owner.companyId,
        false,
        (manager, scope) => this.prepare(manager, scope, actor, event),
      );
      if (prepared) {
        const { reply, employeeIntentIds } = prepared;
        await Promise.all([
          reply && this.deliver(actor, owner.companyId, event, reply),
          employeeIntentIds.length > 0 &&
            this.employeeAssignments.dispatch(
              actor,
              owner.companyId,
              employeeIntentIds,
            ),
        ]);
      }
    } catch (error) {
      if (
        error instanceof HttpException &&
        [400, 403].includes(error.getStatus())
      )
        return;
      throw error;
    }
  }

  private async prepare(
    manager: EntityManager,
    scope: WorkScope,
    actor: Actor,
    event: SupervisorActionReply,
  ) {
    // The initial assignment notification serializes selections across its pages.
    const [context]: ActionContext[] = await manager.query(
      `SELECT msg.id, original.id AS "notificationId", msg.task_id AS "taskId",
         msg.assignment_id AS "assignmentId", msg.content
       FROM public.whatsapp_messages msg
       JOIN public.whatsapp_messages original ON original.company_id = msg.company_id
         AND original.id = CASE WHEN msg.content->>'purpose' = '${supervisorEmployeeListPurpose}'
           THEN msg.related_message_id ELSE msg.id END
         AND original.task_id = msg.task_id AND original.assignment_id = msg.assignment_id
         AND original.employee_id = msg.employee_id AND original.peer_number = msg.peer_number
         AND original.provider_channel_id = msg.provider_channel_id
       WHERE msg.company_id = $1 AND msg.employee_id = $2 AND msg.provider_channel_id = $3
         AND msg.provider_message_id = $4 AND msg.peer_number = $5
         AND msg.direction = 'OUTBOUND' AND msg.kind = 'REPLY' AND msg.state = 'SUBMITTED'
         AND msg.content->>'purpose' IN ('${supervisorAssignmentPurpose}', '${supervisorEmployeeListPurpose}')
         AND original.direction = 'OUTBOUND'
         AND original.kind = 'REPLY' AND original.state = 'SUBMITTED'
         AND original.content->>'purpose' = '${supervisorAssignmentPurpose}'
         AND original.outbound_intent_key = 'supervisor-assignment:' || original.assignment_id
         AND original.updated_at > clock_timestamp() - interval '24 hours'
       FOR UPDATE OF original`,
      [
        scope.companyId,
        scope.employeeId,
        event.channel,
        event.contextId,
        event.number,
      ],
    );
    if (!context) return;

    const selected = Array.isArray(context.content.offers)
      ? context.content.offers.find((offer) => offer.id === event.replyId)
      : undefined;
    const employeeId =
      selected && 'employeeId' in selected ? selected.employeeId : undefined;
    // A selection takes the same task write lock as Web before the source assignment.
    const taskLock = employeeId ? 'UPDATE' : 'SHARE';
    const [task]: { departmentId: string | null; status: string }[] =
      await manager.query(
        `SELECT department_id AS "departmentId", status FROM public.tasks
       WHERE company_id = $1 AND id = $2 FOR ${taskLock}`,
        [scope.companyId, context.taskId],
      );
    if (!task) return;
    const [assignment]: { status: string; supervisorName: string }[] =
      await manager.query(
        `SELECT a.status, CASE WHEN u.is_shared_team_account THEN e.name ELSE u.display_name END AS "supervisorName"
       FROM public.task_assignments a
       JOIN public.employees e ON e.company_id = a.company_id AND e.id = a.employee_id
         AND e.is_active AND e.whatsapp_number = $5
       JOIN public.company_memberships m ON m.company_id = a.company_id AND m.employee_id = e.id
         AND m.role = 'SUPERVISOR' AND m.is_active
       JOIN public.users u ON u.id = m.user_id AND u.role = m.role AND u.is_active
       WHERE a.company_id = $1 AND a.task_id = $2 AND a.id = $3 AND a.employee_id = $4
         AND a.unassigned_at IS NULL AND m.user_id = $6 AND u.auth_version = $7
         AND ${adminTaskAssignment('a')}
       FOR SHARE OF a, e, m, u`,
        [
          scope.companyId,
          context.taskId,
          context.assignmentId,
          scope.employeeId,
          event.number,
          actor.id,
          actor.auth_version,
        ],
      );
    if (!assignment) return;

    const [inbound]: { id: string }[] = await manager.query(
      `INSERT INTO public.whatsapp_messages (
         company_id, provider_channel_id, direction, kind, state, provider_message_id,
         inbound_event_key, peer_number, employee_id, task_id, assignment_id,
         related_message_id, provider_occurred_at, content)
       VALUES ($1, $2, 'INBOUND', 'INBOUND_ACTION', 'PROCESSED', $3, $3, $4, $5, $6, $7, $8, $9,
         jsonb_build_object('purpose', '${actionPurpose}', 'supervisorUserId', $10::text))
       ON CONFLICT (provider_channel_id, inbound_event_key) WHERE direction = 'INBOUND' DO NOTHING
       RETURNING id`,
      [
        scope.companyId,
        event.channel,
        event.messageId,
        event.number,
        scope.employeeId,
        context.taskId,
        context.assignmentId,
        context.id,
        new Date(event.timestamp),
        actor.id,
      ],
    );
    if (!inbound) return;

    let response: Response;
    const employeeIntentIds: string[] = [];
    if (
      task.status === 'COMPLETED' ||
      assignment.status === 'COMPLETED' ||
      (task.departmentId &&
        !scope.supervisorDepartmentIds?.includes(task.departmentId))
    ) {
      response = unavailable;
    } else if (!task.departmentId) {
      response = 'This task needs a department before it can be forwarded.';
    } else {
      response = await this.employeeResponse(
        manager,
        scope,
        actor,
        context,
        task.departmentId,
        selected,
        assignment.supervisorName,
        employeeIntentIds,
      );
    }

    const lease = randomUUID();
    const selection =
      typeof response === 'string' ? undefined : response.selection;
    const [outbound]: { id: string }[] = await manager.query(
      `INSERT INTO public.whatsapp_messages (
         company_id, provider_channel_id, direction, kind, state, outbound_intent_key,
         peer_number, employee_id, task_id, assignment_id, related_message_id, content,
         lease_token, lease_until, attempt_count)
       VALUES ($1, $2, 'OUTBOUND', 'REPLY', 'SENDING', $3, $4, $5, $6, $7, $8, $9::jsonb,
         $10, clock_timestamp() + interval '1 minute', 1)
       ON CONFLICT (company_id, outbound_intent_key) WHERE direction = 'OUTBOUND' DO NOTHING
       RETURNING id`,
      [
        scope.companyId,
        event.channel,
        'supervisor-action-reply:' + inbound.id,
        event.number,
        scope.employeeId,
        context.taskId,
        context.assignmentId,
        selection ? context.notificationId : inbound.id,
        JSON.stringify({
          purpose: selection ? supervisorEmployeeListPurpose : actionPurpose,
          ...selection,
        }),
        lease,
      ],
    );
    return {
      reply: outbound && { id: outbound.id, lease, response },
      employeeIntentIds,
    };
  }

  private async employeeResponse(
    manager: EntityManager,
    scope: WorkScope,
    actor: Actor,
    context: ActionContext,
    departmentId: string,
    selected: SupervisorOffer | undefined,
    supervisorName: string,
    employeeIntentIds: string[],
  ): Promise<Response> {
    const { supervisorId, authVersion, expiresAt } = context.content;
    if (
      supervisorId !== actor.id ||
      authVersion !== actor.auth_version ||
      context.content.departmentId !== departmentId ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= Date.now() ||
      !selected
    )
      return expiredList;

    if ('employeeId' in selected) {
      return this.forwardSelectedEmployee(
        manager,
        scope,
        actor,
        context,
        departmentId,
        selected.employeeId,
        supervisorName,
        employeeIntentIds,
      );
    }
    const { offset } = selected;
    try {
      const candidates = await this.tasks.forwardCandidatesInCompany(
        manager,
        actor,
        scope,
        context.taskId,
        {
          offset,
          limit: supervisorEmployeePageSize,
          expectedAssignmentId: context.assignmentId,
          expectedDepartmentId: departmentId,
        },
      );
      if (!candidates.items.length)
        return 'There are no eligible employees on this page. Open the task in TMS to forward it.';

      return buildSupervisorEmployeeList({
        items: candidates.items,
        hasMore: candidates.hasMore,
        offset,
        body: 'Choose an employee to forward this task.',
        selection: {
          departmentId,
          supervisorId,
          authVersion,
          expiresAt,
        },
      });
    } catch (error) {
      if (
        error instanceof HttpException &&
        [403, 404, 409].includes(error.getStatus())
      )
        return unavailable;
      throw error;
    }
  }

  private async forwardSelectedEmployee(
    manager: EntityManager,
    scope: WorkScope,
    actor: Actor,
    context: ActionContext,
    departmentId: string,
    employeeId: string,
    supervisorName: string,
    employeeIntentIds: string[],
  ) {
    const forwarded = await this.tasks
      .forwardInCompany(manager, actor, scope, context.taskId, employeeId, {
        expectedAssignmentId: context.assignmentId,
        expectedDepartmentId: departmentId,
      })
      .catch((error: unknown) => {
        if (
          error instanceof HttpException &&
          [403, 404, 409].includes(error.getStatus())
        )
          return undefined;
        throw error;
      });
    if (!forwarded)
      return 'This employee is no longer eligible. Open the task in TMS to forward it.';
    if (!forwarded.added)
      return 'This employee is already assigned to the task.';
    if (!forwarded.assignmentId)
      throw new Error('Forwarding did not return the new assignment ID.');

    const intents = await this.employeeAssignments.enqueue(
      manager,
      scope.companyId,
      actor,
      [forwarded.assignmentId],
      supervisorName,
    );
    employeeIntentIds.push(...intents);
    return 'Task forwarded to the selected employee.';
  }

  private async deliver(
    actor: Actor,
    companyId: string,
    event: SupervisorActionReply,
    prepared: PreparedResponse,
  ) {
    let outcome: SendResult | { state: 'QUEUED'; code: string };
    if (!canReply(event)) {
      outcome = { state: 'QUEUED', code: 'RECIPIENT_WINDOW_UNCONFIRMED' };
    } else if (
      typeof prepared.response !== 'string' &&
      prepared.response.selection.expiresAt <= Date.now()
    ) {
      outcome = { state: 'FAILED', code: 'EMPLOYEE_LIST_EXPIRED' };
    } else {
      try {
        outcome =
          typeof prepared.response === 'string'
            ? await this.meta.sendText(event.number, prepared.response)
            : await this.meta.sendInteractive(
                event.number,
                prepared.response.list,
              );
      } catch {
        outcome = { state: 'UNCERTAIN', code: 'META_TRANSPORT_ERROR' };
      }
    }
    const providerId = outcome.state === 'SUBMITTED' ? outcome.messageId : null;
    const errorCode = outcome.state === 'SUBMITTED' ? null : outcome.code;
    try {
      await this.core.scoped(actor, companyId, false, (manager) =>
        manager.query(
          `UPDATE public.whatsapp_messages SET state = $4, provider_message_id = $5, last_error_code = $6,
           lease_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
         WHERE company_id = $1 AND id = $2 AND lease_token = $3 AND state = 'SENDING'`,
          [
            companyId,
            prepared.id,
            prepared.lease,
            outcome.state,
            providerId,
            errorCode,
          ],
        ),
      );
    } catch {
      this.logger.warn({
        event: 'Supervisor action reply outcome could not be recorded',
        intentId: prepared.id,
      });
    }
  }
}
