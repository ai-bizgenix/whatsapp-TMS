import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { CoreService } from '../core/core.service';
import { customerServiceWindowMs } from './notification-window-tracker';
import {
  SupervisorAssignmentNotifications,
  supervisorWindowEvidencePurpose,
} from './supervisor-assignment-notifications.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { shortcutRejectionPurpose } from './whatsapp-task-shortcut-selection';

type InboundWindowMessage = {
  channel: string;
  messageId: string;
  number: string;
  timestamp: number;
};

@Injectable()
export class WhatsAppSupervisorWindowService {
  constructor(
    private readonly core: CoreService,
    private readonly access: WhatsAppDashboardAccessService,
    private readonly notifications: SupervisorAssignmentNotifications,
  ) {}

  // Only the signature-validated Meta webhook supplies these event fields.
  async record(event: InboundWindowMessage): Promise<void> {
    const age = Date.now() - event.timestamp;
    if (
      !/^\d{1,128}$/.test(event.channel) ||
      event.channel !== process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ||
      !/^wamid\.[!-~]{1,249}$/.test(event.messageId) ||
      !/^\+[1-9]\d{1,14}$/.test(event.number) ||
      !Number.isSafeInteger(event.timestamp) ||
      age < 0 ||
      age >= customerServiceWindowMs
    )
      return;

    try {
      const { actor, memberships } = await this.access.resolve(event.number);
      if (actor.role !== 'SUPERVISOR' || memberships.length !== 1) return;
      const { companyId, employeeId } = memberships[0];
      if (!employeeId) return;

      const evidenceId = await this.core.scoped(
        actor,
        companyId,
        false,
        async (manager, scope) => {
          if (scope.employeeId !== employeeId) return;
          const values = [
            scope.companyId,
            event.channel,
            event.messageId,
            event.number,
            scope.employeeId,
            new Date(event.timestamp),
          ];
          const [inserted]: { id: string }[] = await manager.query(
            `INSERT INTO public.whatsapp_messages (
               company_id, provider_channel_id, direction, kind, state,
               provider_message_id, inbound_event_key, peer_number, employee_id,
               provider_occurred_at, content)
             SELECT $1, $2, 'INBOUND', 'INBOUND_MESSAGE', 'PROCESSED',
               $3, $3, e.whatsapp_number, $5, $6,
               jsonb_build_object('purpose', '${supervisorWindowEvidencePurpose}', 'supervisorUserId', $7::text)
             FROM public.employees e
             WHERE e.company_id = $1 AND e.id = $5 AND e.is_active AND e.whatsapp_number = $4
             ON CONFLICT (provider_channel_id, inbound_event_key) WHERE direction = 'INBOUND' DO NOTHING
             RETURNING id`,
            [...values, actor.id],
          );
          if (inserted) return inserted.id;

          // TASK and button handling can already have stored the signed event.
          // A replay can also resume a retry interrupted after evidence commit.
          const exactEvent = `company_id = $1 AND provider_channel_id = $2 AND inbound_event_key = $3
               AND provider_message_id = $3 AND peer_number = $4 AND employee_id = $5
               AND provider_occurred_at = $6 AND direction = 'INBOUND' AND state = 'PROCESSED'`;
          const [existing]: {
            id: string;
            purpose: string | null;
            supervisorUserId: string | null;
          }[] = await manager.query(
            `SELECT id, content->>'purpose' AS purpose,
                 content->>'supervisorUserId' AS "supervisorUserId" FROM public.whatsapp_messages
               WHERE ${exactEvent}`,
            values,
          );
          if (existing?.purpose !== shortcutRejectionPurpose)
            return existing?.id;

          // A rejected shortcut can already own the inbound key. Its signed
          // sender still opens the window after rechecking the current binding.
          await this.access.requireLockedBinding(
            manager,
            scope,
            actor,
            event.number,
          );
          if (existing.supervisorUserId !== null)
            return existing.supervisorUserId === actor.id
              ? existing.id
              : undefined;
          const [amended, rowCount]: [{ id: string }[], number] =
            await manager.query(
              `UPDATE public.whatsapp_messages
             SET content = content || jsonb_build_object('supervisorUserId', $7::text), updated_at = clock_timestamp()
             WHERE ${exactEvent} AND owner_user_id IS NULL
               AND kind IN ('INBOUND_MESSAGE', 'INBOUND_ACTION')
               AND content->>'purpose' = $8 AND NOT (content ? 'supervisorUserId')
             RETURNING id`,
              [...values, actor.id, shortcutRejectionPurpose],
            );
          return rowCount === 1 ? amended[0]?.id : undefined;
        },
        { includeSupervisorDepartments: false },
      );
      if (evidenceId)
        await this.notifications.retryWindowDeferred(
          actor,
          companyId,
          evidenceId,
        );
    } catch (error) {
      if (
        !(error instanceof ForbiddenException) &&
        !(error instanceof BadRequestException)
      )
        throw error;
    }
  }
}
