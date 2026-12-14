import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { Actor, CoreService, id, WorkScope } from '../core/core.service';
import { TaskService } from '../task/task.service';
import { MetaWhatsappClient, SendResult } from './meta-whatsapp.client';
import {
  isWhatsAppNotificationTestMode,
  type RecipientWindowState,
} from './notification-test-mode';
import {
  customerServiceWindowMs,
  WhatsAppNotificationWindowTracker,
} from './notification-window-tracker';
import { parseTaskCommand, TaskCommand } from './task-command';
import { whatsappLogMessageId } from './whatsapp-log-fields';

type InboundText = {
  channel: string;
  messageId: string;
  number: string;
  timestamp: number;
  body: string;
};

type Sender = { actor: Actor; companyId: string };
type NotificationTestTrace = { stage: string; assigneeReasons?: string[][] };
type Delivery = {
  id: string;
  purpose: 'TASK_CREATED' | 'TASK_NOTIFICATION_TEST';
  recipientId?: string;
  send: () => Promise<SendResult>;
};

const diagnosticValidationMessages = new Set([
  'WhatsApp sender configuration is invalid.',
  'WhatsApp notification test mode is disabled.',
  'The company or WhatsApp account is ambiguous. Ask an Admin to check the registration.',
  'Company access unavailable. Check the company name and your registered WhatsApp number.',
  'Your role cannot create tasks.',
  'Select a company you manage or belong to.',
  'Company access is unavailable.',
  'Company access unavailable.',
  'Subcategory not found in this company.',
  'Choose an active department in this subcategory.',
  'Choose an active department in this company.',
  'Choose a department in your supervised scope.',
  'More than one eligible assignee has that name.',
  'Choose an active assignee in this department with a verified WhatsApp number.',
]);

@Injectable()
export class WhatsAppTaskService {
  private readonly logger = new Logger(WhatsAppTaskService.name);
  private readonly windowLogKey = randomBytes(32);
  private readonly trackerId = createHmac('sha256', this.windowLogKey)
    .update('tracker')
    .digest('hex')
    .slice(0, 12);

  constructor(
    private readonly core: CoreService,
    private readonly tasks: TaskService,
    private readonly meta: MetaWhatsappClient,
    private readonly windowTracker: WhatsAppNotificationWindowTracker,
  ) {}

  async receive(event: InboundText): Promise<void> {
    const testMode = isWhatsAppNotificationTestMode();
    if (testMode) this.rememberRecipientMessage(event);
    let sender: Sender;
    let confirmation: Delivery | null;
    let eventKey: string | undefined;
    try {
      const command = parseTaskCommand(event.body);
      if (!command) return;
      if (testMode) {
        eventKey = createHash('sha256')
          .update(JSON.stringify([event.channel, event.messageId]))
          .digest('hex');
      }
      sender = await this.findSender(event.number, command.company);
      if (!sender) {
        throw new ForbiddenException(
          'Company access unavailable. Check the company name and your registered WhatsApp number.',
        );
      }
      if (sender.actor.role === 'EMPLOYEE') {
        throw new ForbiddenException('Your role cannot create tasks.');
      }
      if (eventKey)
        return this.runNotificationTest(sender, event, command, eventKey);
      confirmation = await this.createTask(sender, event, command);
    } catch (error) {
      if (eventKey)
        this.logTestFailure(eventKey, 'sender', { stage: 'findSender' }, error);
      if (
        !(error instanceof BadRequestException) &&
        !(error instanceof ForbiddenException)
      ) {
        if (eventKey && !(error instanceof HttpException))
          throw new InternalServerErrorException(
            'WhatsApp notification test failed.',
          );
        throw error;
      }
      const result = await this.reply(event, error.message);
      this.logOutcome('TASK_REJECTED', result);
      return;
    }
    if (confirmation) await this.deliver(sender, confirmation);
  }

  private rememberRecipientMessage(event: InboundText) {
    if (
      !this.windowTracker.remember(event.channel, event.number, event.timestamp)
    )
      return;
    this.logger.log({
      event: 'WhatsApp notification test inbound window recorded',
      ...this.windowLogDetails(event.channel, event.number),
      state: this.recipientWindowState(event.channel, event.number),
    });
  }

  private windowLogDetails(channel: string, phone: string) {
    return {
      tracker: this.trackerId,
      recipientSuffix: phone.length > 5 ? phone.slice(-4) : undefined,
      windowReference: createHmac('sha256', this.windowLogKey)
        .update(channel + ':' + phone)
        .digest('hex')
        .slice(0, 16),
    };
  }

  private recipientWindowState(
    channel: string,
    phone: string,
  ): RecipientWindowState {
    const lastMessage = this.windowTracker.timestamp(channel, phone);
    const now = Date.now();
    if (lastMessage === undefined) return 'RECIPIENT_WINDOW_NOT_RECORDED';
    if (lastMessage > now) return 'RECIPIENT_WINDOW_TIMESTAMP_IN_FUTURE';
    if (now - lastMessage >= customerServiceWindowMs)
      return 'RECIPIENT_WINDOW_EXPIRED';
    return 'RECIPIENT_WINDOW_OPEN';
  }

  private async runNotificationTest(
    sender: Sender,
    event: InboundText,
    command: TaskCommand,
    eventKey: string,
  ) {
    const trace: NotificationTestTrace = { stage: 'CoreService.scoped' };
    try {
      const delivery = await this.prepareTestNotification(
        sender,
        event,
        command,
        eventKey,
        trace,
      );
      if (delivery) await this.deliver(sender, delivery);
    } catch (error) {
      this.logTestFailure(eventKey, 'notification', trace, error);
      if (
        error instanceof BadRequestException ||
        error instanceof ForbiddenException
      ) {
        return;
      }
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'WhatsApp notification test failed.',
      );
    }
  }

  private logTestFailure(
    eventKey: string,
    branch: 'sender' | 'notification',
    trace: NotificationTestTrace,
    error: unknown,
  ) {
    const failure = error as
      | {
          code?: unknown;
          constraint?: unknown;
          table?: unknown;
          column?: unknown;
        }
      | undefined;
    const safeIdentifier = (value: unknown) =>
      typeof value === 'string' && /^[a-z_][a-z0-9_]{0,62}$/.test(value)
        ? value
        : undefined;
    const code =
      typeof failure?.code === 'string' &&
      /^(?:[0-9A-Z]{5}|E[A-Z0-9_]{2,23})$/.test(failure.code)
        ? failure.code
        : undefined;
    const reason =
      error instanceof HttpException &&
      diagnosticValidationMessages.has(error.message)
        ? error.message
        : error instanceof Error &&
            error.message === 'Connection terminated due to connection timeout'
          ? 'Database connection timed out.'
          : undefined;
    this.logger.warn({
      event: 'WhatsApp notification test failed',
      reference: eventKey.slice(0, 12),
      tracker: this.trackerId,
      branch,
      stage: trace.stage,
      status: error instanceof HttpException ? error.getStatus() : undefined,
      reason,
      assigneeReasons: trace.assigneeReasons,
      databaseCode: code,
      constraint: safeIdentifier(failure?.constraint),
      table: safeIdentifier(failure?.table),
      column: safeIdentifier(failure?.column),
    });
  }

  private async prepareTestNotification(
    sender: Sender,
    event: InboundText,
    command: TaskCommand,
    eventKey: string,
    trace: NotificationTestTrace,
  ): Promise<Delivery | undefined> {
    return this.core.scoped(
      sender.actor,
      sender.companyId,
      false,
      async (manager, scope) => {
        trace.stage = 'senderBinding';
        const company = await this.senderBinding(
          manager,
          sender,
          event.number,
          command.company,
          { lock: true },
        );
        if (!company)
          throw new ForbiddenException('Company access unavailable.');
        const placement = await this.resolvePlacement(
          manager,
          scope,
          command,
          trace,
        );
        trace.stage = 'TaskService.resolveWhatsAppTestNotificationAssignee';
        const assignee =
          await this.tasks.resolveWhatsAppTestNotificationAssignee(
            manager,
            sender.actor,
            scope,
            placement.department_id,
            command.assignee,
            (phone) => {
              const state = this.recipientWindowState(event.channel, phone);
              this.logger.log({
                event: 'WhatsApp notification test recipient window checked',
                reference: eventKey.slice(0, 12),
                ...this.windowLogDetails(event.channel, phone),
                state,
              });
              return state;
            },
            (reasons) => {
              trace.assigneeReasons = reasons;
            },
          );
        trace.stage = 'prepareTestNotification.insertClaim';
        const [queued]: { id: string }[] = await manager.query(
          `INSERT INTO public.whatsapp_messages
            (company_id, provider_channel_id, direction, kind, state,
             outbound_intent_key, peer_number, employee_id, content)
           VALUES ($1, $2, 'OUTBOUND', 'REPLY', 'QUEUED', $3, $4, $5,
                   '{"purpose":"TASK_NOTIFICATION_TEST"}'::jsonb)
           ON CONFLICT (company_id, outbound_intent_key) WHERE direction = 'OUTBOUND'
           DO NOTHING RETURNING id`,
          [
            scope.companyId,
            event.channel,
            'notification-test:' + eventKey,
            assignee.phone,
            assignee.id,
          ],
        );
        trace.stage = 'prepareTestNotification.commit';
        if (!queued) return;
        return {
          id: queued.id,
          purpose: 'TASK_NOTIFICATION_TEST',
          recipientId: assignee.id,
          send: () => {
            const state = this.recipientWindowState(
              event.channel,
              assignee.phone,
            );
            if (state !== 'RECIPIENT_WINDOW_OPEN') {
              return Promise.resolve({
                state: 'FAILED',
                code: state,
              });
            }
            return this.sendTestAssignment(
              assignee,
              company,
              placement,
              command,
            );
          },
        };
      },
    );
  }

  private async findSender(number: string, company: string) {
    // Team phones are tenant-scoped. Configured account IDs only select candidates.
    const candidates = (process.env.WHATSAPP_TEAM_USER_IDS ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    let teamUsers: string[];
    try {
      teamUsers = candidates.map(id);
    } catch {
      throw new ServiceUnavailableException(
        'WhatsApp sender configuration is invalid.',
      );
    }
    return (await this.core.db()).transaction(async (manager) => {
      const actors: Actor[] = await manager.query(
        `SELECT id, role, display_name, email, auth_version FROM public.users
         WHERE is_active AND (
           (role = 'ADMIN' AND whatsapp_number = $1)
           OR (role IN ('EMPLOYEE', 'SUPERVISOR') AND id = ANY($2::uuid[]))
         ) ORDER BY id`,
        [number, teamUsers],
      );
      const matches: Sender[] = [];
      for (const actor of actors) {
        for (const companyId of await this.core.membershipIds(manager, actor)) {
          const sender = { actor, companyId };
          if (await this.senderBinding(manager, sender, number, company)) {
            matches.push(sender);
          }
        }
      }
      if (matches.length > 1) {
        throw new BadRequestException(
          'The company or WhatsApp account is ambiguous. Ask an Admin to check the registration.',
        );
      }
      return matches[0];
    });
  }

  private async senderBinding(
    manager: EntityManager,
    { actor, companyId }: Sender,
    number: string,
    company: string,
    { lock = false } = {},
  ) {
    const [match] = await manager.query(
      `SELECT c.name FROM public.companies c
       JOIN public.company_memberships m ON m.company_id = c.id
       JOIN public.users u ON u.id = m.user_id AND u.role = m.role
       LEFT JOIN public.employees e ON e.company_id = m.company_id AND e.id = m.employee_id
       WHERE c.id = $1 AND c.is_active AND lower(btrim(c.name)) = lower($2)
         AND m.user_id = $3 AND m.role = $4 AND m.is_active
         AND u.is_active AND u.auth_version = $5
         AND CASE WHEN m.role = 'ADMIN'
           THEN u.whatsapp_number = $6
           ELSE e.is_active AND e.whatsapp_number = $6
         END ${lock ? 'FOR SHARE OF c, m, u' : ''}`,
      [companyId, company, actor.id, actor.role, actor.auth_version, number],
    );
    return match as { name: string } | undefined;
  }

  private async createTask(
    sender: Sender,
    event: InboundText,
    command: TaskCommand,
  ): Promise<Delivery | null> {
    return this.tasks.writeWithAssignmentNotifications<Delivery | null>(
      sender.actor,
      sender.companyId,
      async (manager, scope, enqueue) => {
        const company = await this.senderBinding(
          manager,
          sender,
          event.number,
          command.company,
          { lock: true },
        );
        if (!company)
          throw new ForbiddenException('Company access unavailable.');

        const [inbound] = await manager.query(
          `INSERT INTO public.whatsapp_messages
            (company_id, provider_channel_id, direction, kind, state,
             provider_message_id, inbound_event_key, peer_number, employee_id,
             owner_user_id, provider_occurred_at)
           VALUES ($1, $2, 'INBOUND', 'INBOUND_MESSAGE', 'RECEIVED',
                   $3, $3, $4, $5, $6, $7)
           ON CONFLICT (provider_channel_id, inbound_event_key) WHERE direction = 'INBOUND'
           DO NOTHING RETURNING id`,
          [
            scope.companyId,
            event.channel,
            event.messageId,
            event.number,
            scope.employeeId,
            scope.employeeId ? null : sender.actor.id,
            new Date(event.timestamp),
          ],
        );
        if (!inbound) return null;

        const placement = await this.resolvePlacement(manager, scope, command);
        const assignee = await this.tasks.resolveWhatsAppAssignee(
          manager,
          sender.actor,
          scope,
          placement.department_id,
          command.assignee,
        );
        const { id: taskId } = await this.tasks.createInCompany(
          manager,
          sender.actor,
          scope,
          {
            title: command.title,
            description: command.description,
            dueDate: command.dueDate,
            isImportant: command.isImportant,
            departmentId: placement.department_id,
            assignedEmployeeIds: [assignee.id],
          },
          inbound.id,
          enqueue,
        );
        await manager.query(
          `UPDATE public.whatsapp_messages
           SET task_id = $3, state = 'PROCESSED', updated_at = now()
           WHERE company_id = $1 AND id = $2`,
          [scope.companyId, inbound.id, taskId],
        );
        const [confirmation] = await manager.query(
          `INSERT INTO public.whatsapp_messages
            (company_id, provider_channel_id, direction, kind, state,
             outbound_intent_key, peer_number, employee_id, owner_user_id,
             task_id, related_message_id, content)
           VALUES ($1, $2, 'OUTBOUND', 'REPLY', 'QUEUED', $4, $5, $6, $7, $8, $3,
                   '{"purpose":"TASK_CREATED"}'::jsonb)
           RETURNING id`,
          [
            scope.companyId,
            event.channel,
            inbound.id,
            inbound.id + ':created',
            event.number,
            scope.employeeId,
            scope.employeeId ? null : sender.actor.id,
            taskId,
          ],
        );
        return {
          id: confirmation.id,
          purpose: 'TASK_CREATED',
          send: () =>
            this.replyConfirmation(
              event,
              [
                'Task assigned successfully!',
                '',
                'Task: ' + command.title,
                'Subcategory: ' + placement.subcategory,
                'Assigned To: ' + assignee.name,
                'Due Date: ' + command.displayDate,
                ...(command.description
                  ? ['Description: ' + command.description]
                  : []),
              ].join('\n'),
            ),
        };
      },
      'WHATSAPP',
    );
  }

  private sendTestAssignment(
    assignee: { name: string; phone: string },
    company: { name: string },
    placement: { subcategory: string; department: string | null },
    command: TaskCommand,
  ): Promise<SendResult> {
    const values = [
      assignee.name,
      company.name,
      placement.subcategory,
      placement.department,
      command.title,
      command.displayDate,
    ];
    return this.meta.sendAssignment(
      assignee.phone,
      values,
      command.description,
    );
  }

  private async resolvePlacement(
    manager: EntityManager,
    scope: WorkScope,
    command: TaskCommand,
    trace?: NotificationTestTrace,
  ) {
    if (trace) trace.stage = 'resolvePlacement';
    const [placement]: {
      subcategory: string;
      department_id: string | null;
      department: string | null;
    }[] = await manager.query(
      `SELECT s.name AS subcategory, d.id AS department_id, d.name AS department
       FROM public.subcategories s
       LEFT JOIN public.departments d ON d.company_id = s.company_id
         AND d.subcategory_id = s.id AND d.is_active AND lower(btrim(d.name)) = lower($3)
       WHERE s.company_id = $1 AND lower(btrim(s.name)) = lower($2)`,
      [scope.companyId, command.subcategory, command.department],
    );
    if (!placement)
      throw new BadRequestException('Subcategory not found in this company.');
    if (!placement.department_id)
      throw new BadRequestException(
        'Choose an active department in this subcategory.',
      );
    return placement;
  }

  private reply(event: InboundText, message: string): Promise<SendResult> {
    if (Date.now() - event.timestamp >= customerServiceWindowMs) {
      return Promise.resolve({
        state: 'FAILED',
        code: 'SERVICE_WINDOW_EXPIRED',
      });
    }
    return this.meta.sendText(event.number, message);
  }

  private async replyConfirmation(
    event: InboundText,
    message: string,
  ): Promise<SendResult> {
    let remaining = message;
    while (remaining.length > 4096) {
      let end = 4096;
      // Use UTF-16 length conservatively without splitting a surrogate pair.
      if (
        /[\uD800-\uDBFF]/.test(remaining[end - 1]) &&
        /[\uDC00-\uDFFF]/.test(remaining[end])
      )
        end--;
      const result = await this.reply(event, remaining.slice(0, end));
      // Stop on rejection or ambiguity; never replay already submitted parts.
      if (result.state !== 'SUBMITTED') return result;
      remaining = remaining.slice(end);
    }
    return this.reply(event, remaining);
  }

  private async deliver(sender: Sender, delivery: Delivery) {
    let result: SendResult;
    try {
      result = await delivery.send();
    } catch {
      result = { state: 'UNCERTAIN', code: 'META_TRANSPORT_ERROR' };
    }
    if (result.state === 'SUBMITTED') {
      this.logger.log({
        event: 'WhatsApp outbound submitted',
        id: whatsappLogMessageId(result.messageId),
        attemptId: delivery.id,
        purpose: delivery.purpose,
        recipientId: delivery.recipientId,
        state: result.state,
      });
    } else if (delivery.recipientId) {
      this.logger.warn(
        'WhatsApp notification test recipient ' +
          delivery.recipientId +
          ' ' +
          result.state +
          ' (' +
          result.code +
          ')',
      );
    } else {
      this.logOutcome(delivery.purpose, result);
    }
    try {
      await this.core.scoped(
        sender.actor,
        sender.companyId,
        false,
        async (manager, scope) => {
          await manager.query(
            `UPDATE public.whatsapp_messages SET state = $3, provider_message_id = $4,
               last_error_code = $5, attempt_count = attempt_count + 1, updated_at = now()
             WHERE company_id = $1 AND id = $2 AND state = 'QUEUED'`,
            [
              scope.companyId,
              delivery.id,
              result.state,
              result.state === 'SUBMITTED' ? result.messageId : null,
              result.state === 'SUBMITTED' ? null : result.code,
            ],
          );
        },
        { includeSupervisorDepartments: false },
      );
    } catch {
      this.logger.error(
        'Could not persist WhatsApp outcome for ' + delivery.purpose + '.',
      );
    }
  }

  private logOutcome(purpose: string, result: SendResult) {
    if (result.state !== 'SUBMITTED') {
      this.logger.warn(
        'WhatsApp ' + purpose + ' ' + result.state + ' (' + result.code + ').',
      );
    }
  }
}
