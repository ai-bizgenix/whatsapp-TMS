import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskService } from '../task/task.service';
import { validDashboardInteractive } from './dashboard-interactive';
import { MetaWhatsappClient, type SendResult } from './meta-whatsapp.client';
import { customerServiceWindowMs } from './notification-window-tracker';
import { formatShortcutDeadline } from './whatsapp-task-shortcut.deadline';
import {
  WhatsAppDashboardAccessService,
  type DashboardMembership,
} from './whatsapp-dashboard-access.service';
import {
  claimShortcutReply,
  findShortcutPrompt,
  finishShortcutReply,
  hasPublishingShortcutPrompt,
  linkShortcutTask,
  lockShortcutCommand,
  queueShortcutReply,
  recordShortcutEvent,
  replacePendingShortcuts,
  shortcutReplay,
  type ShortcutDelivery,
  type ShortcutEventKind,
  type ShortcutParticipant,
} from './whatsapp-task-shortcut-ledger';
import {
  pendingShortcutContext,
  readShortcutContext,
  shortcutActionPurpose,
  shortcutCommandPurpose,
  shortcutDisplayField,
  shortcutMenu,
  shortcutRejectionPurpose,
  type ShortcutActorBinding,
  type ShortcutDraft,
  type ShortcutEvent,
  type ShortcutSelection,
  type ShortcutTarget,
} from './whatsapp-task-shortcut-selection';
import { WhatsAppTaskShortcutScopeService } from './whatsapp-task-shortcut.scope.service';
import { WhatsAppTaskShortcutService } from './whatsapp-task-shortcut.service';
import {
  shortcutPlacementKey,
  type ShortcutActor,
  type ShortcutCode,
  type ShortcutResolution,
} from './whatsapp-task-shortcut.types';

const actorChanged =
  'Your WhatsApp task authority is no longer available. Check your registration and access.';
const recipientChanged =
  'This person is no longer eligible in that placement or has no registered WhatsApp number. Please check the roster and try again.';
const invalidSelection =
  'This selection is unavailable. Tap the newest list again or resend the task shortcut.';
const expiredSelection =
  'This selection has expired. Please resend the task shortcut.';
const consumedSelection =
  'A task has already been assigned from this selection.';
const supersededSelection =
  'A newer shortcut replaced this list. Use the latest reply.';
const assignmentFailed = 'The task could not be created. Please try again.';
const refineSelection =
  'The matches cannot be shown in one unambiguous WhatsApp list. Use the full name or narrow the role, department, or shop.';

class ShortcutRejection extends Error {}

type Identity = {
  actor: Actor & Pick<ShortcutActor, 'role'>;
  memberships: DashboardMembership[];
};
type Enqueue = NonNullable<Parameters<TaskService['createInCompany']>[5]>;

function identityUnavailable(error: unknown) {
  return (
    error instanceof ForbiddenException ||
    error instanceof UnauthorizedException ||
    error instanceof BadRequestException
  );
}

function participant(
  actor: Actor,
  membership: DashboardMembership,
): ShortcutParticipant {
  return {
    companyId: membership.companyId,
    employeeId: membership.employeeId,
    ownerUserId: actor.role === 'ADMIN' ? actor.id : null,
  };
}

function currentMembership(
  identity: Identity,
  companyId: string,
  expected: ShortcutActor,
) {
  const { actor, memberships } = identity;
  if (
    actor.id !== expected.userId ||
    actor.role !== expected.role ||
    actor.auth_version !== expected.authVersion
  )
    return;
  return memberships.find((membership) => membership.companyId === companyId);
}

function evidence(actor: ShortcutActorBinding) {
  return actor.role === 'SUPERVISOR' ? { supervisorUserId: actor.userId } : {};
}

@Injectable()
export class WhatsAppTaskShortcutExecutionService {
  private readonly logger = new Logger(
    WhatsAppTaskShortcutExecutionService.name,
  );

  constructor(
    private readonly core: CoreService,
    private readonly access: WhatsAppDashboardAccessService,
    private readonly resolver: WhatsAppTaskShortcutService,
    private readonly scopeService: WhatsAppTaskShortcutScopeService,
    private readonly tasks: TaskService,
    private readonly meta: MetaWhatsappClient,
  ) {}

  async receive(event: ShortcutEvent & { body: string }): Promise<void> {
    if (await this.resume(event)) return;
    const result = await this.resolver.resolve(event);
    const identity = await this.identify(event);
    if (!identity) return;

    const fallback = participant(identity.actor, identity.memberships[0]);
    if (
      !('candidates' in result) ||
      result.kind === 'AMBIGUOUS_MATCH' ||
      result.kind === 'AMBIGUOUS_PLACEMENT'
    ) {
      await this.reject(
        event,
        'INBOUND_MESSAGE',
        fallback,
        result.reason ?? invalidSelection,
      );
      return;
    }

    const [first] = result.candidates;
    const placement = first?.placements[0];
    if (
      !placement ||
      result.candidates.some(
        (candidate) =>
          candidate.placements.length !== 1 ||
          candidate.placements[0].companyId !== placement.companyId,
      )
    ) {
      await this.reject(event, 'INBOUND_MESSAGE', fallback, refineSelection);
      return;
    }
    const membership = currentMembership(
      identity,
      placement.companyId,
      result.actor,
    );
    if (!membership) {
      await this.reject(event, 'INBOUND_MESSAGE', fallback, actorChanged);
      return;
    }

    const binding = { ...result.actor, employeeId: membership.employeeId };
    const sender = participant(identity.actor, membership);
    const draft = {
      title: result.title,
      dueAt: result.dueAt,
      dueDisplay: result.dueDisplay,
      isImportant: result.isImportant,
    };
    // Exact text and deadline, with the resolved shop and any implicit Supervisor department.
    const intentKey = createHash('sha256')
      .update(
        JSON.stringify([
          event.body.trim(),
          draft.title,
          draft.dueAt,
          placement.code,
          binding.role === 'SUPERVISOR' ? placement.departmentId : null,
        ]),
      )
      .digest('hex');
    await this.run(event, 'INBOUND_MESSAGE', sender, () =>
      this.tasks.writeWithAssignmentNotifications(
        identity.actor,
        sender.companyId,
        async (manager, scope, enqueue) => {
          await this.requireCurrentBinding(
            manager,
            scope,
            identity.actor,
            sender,
            event.number,
          );
          if (
            result.kind === 'EXACT_MULTIPLE' ||
            result.kind === 'FUZZY_MULTIPLE'
          )
            return this.offer(
              manager,
              scope,
              sender,
              event,
              result,
              binding,
              draft,
              intentKey,
            );
          if (result.candidates.length !== 1)
            throw new ShortcutRejection(refineSelection);

          const commandId = await recordShortcutEvent(
            manager,
            sender,
            event,
            'INBOUND_MESSAGE',
            {
              purpose: shortcutCommandPurpose,
              version: 1,
              actor: binding,
              draft,
              intentKey,
              ...evidence(binding),
            },
          );
          if (!commandId) return;
          await replacePendingShortcuts(
            manager,
            sender,
            event,
            binding,
            intentKey,
            commandId,
          );
          return this.assign(
            manager,
            scope,
            identity.actor,
            sender,
            event,
            commandId,
            commandId,
            draft,
            {
              employeeId: first.employeeId,
              employeeRole: first.employeeRole,
              placement,
            },
            binding,
            enqueue,
          );
        },
        'WHATSAPP',
      ),
    );
  }

  async select(event: ShortcutSelection): Promise<void> {
    if (await this.resume(event)) return;
    const db = await this.core.db();
    let prompt = await findShortcutPrompt(db, event);
    const identity = await this.identify(event);
    if (!prompt && identity) {
      const { id: userId, role, auth_version: authVersion } = identity.actor;
      const publishing = () =>
        hasPublishingShortcutPrompt(
          db,
          event,
          { userId, role, authVersion },
          identity.memberships.map(({ companyId }) => companyId),
        );
      if (await publishing()) {
        for (const delay of [50, 150, 300]) {
          await wait(delay);
          prompt = await findShortcutPrompt(db, event);
          if (prompt) break;
        }
        // Leave the event unacknowledged so Meta can redeliver the same signed tap.
        if (!prompt && (await publishing()))
          throw new ServiceUnavailableException(
            'WhatsApp selection context is still being published.',
          );
      }
      // The menu can become SUBMITTED between the provider-ID and lease reads.
      prompt ??= await findShortcutPrompt(db, event);
    }
    if (!prompt) {
      if (identity)
        await this.reject(
          event,
          'INBOUND_ACTION',
          participant(identity.actor, identity.memberships[0]),
          invalidSelection,
        );
      return;
    }
    if (!identity) {
      await this.reject(
        event,
        'INBOUND_ACTION',
        prompt,
        actorChanged,
        prompt.commandId,
      );
      return;
    }
    const membership = identity.memberships.find(
      ({ companyId }) => companyId === prompt.companyId,
    );
    if (!membership) {
      await this.reject(
        event,
        'INBOUND_ACTION',
        prompt,
        actorChanged,
        prompt.commandId,
      );
      return;
    }
    const sender = participant(identity.actor, membership);
    if (
      prompt.employeeId !== sender.employeeId ||
      prompt.ownerUserId !== sender.ownerUserId
    ) {
      await this.reject(
        event,
        'INBOUND_ACTION',
        prompt,
        actorChanged,
        prompt.commandId,
      );
      return;
    }

    await this.run(
      event,
      'INBOUND_ACTION',
      sender,
      () =>
        this.tasks.writeWithAssignmentNotifications(
          identity.actor,
          sender.companyId,
          async (manager, scope, enqueue) => {
            await this.requireCurrentBinding(
              manager,
              scope,
              identity.actor,
              sender,
              event.number,
            );
            const command = await lockShortcutCommand(manager, event, prompt);
            const context = readShortcutContext(command?.content);
            if (!command || !context)
              throw new ShortcutRejection(invalidSelection);
            const current = currentMembership(
              identity,
              scope.companyId,
              context.actor,
            );
            if (!current || context.actor.employeeId !== scope.employeeId)
              throw new ShortcutRejection(actorChanged);
            if (command.taskId || context.status === 'CONSUMED')
              throw new ShortcutRejection(consumedSelection);
            if (context.status === 'SUPERSEDED')
              throw new ShortcutRejection(supersededSelection);
            if (Date.now() >= context.expiresAt)
              throw new ShortcutRejection(expiredSelection);
            const offer = context.offers.find(({ id }) => id === event.replyId);
            if (!offer) throw new ShortcutRejection(invalidSelection);

            const actionId = await recordShortcutEvent(
              manager,
              sender,
              event,
              'INBOUND_ACTION',
              {
                purpose: shortcutActionPurpose,
                version: 1,
                actor: context.actor,
                ...evidence(context.actor),
              },
              command.id,
            );
            if (!actionId) return;
            return this.assign(
              manager,
              scope,
              identity.actor,
              sender,
              event,
              command.id,
              actionId,
              context.draft,
              offer,
              context.actor,
              enqueue,
            );
          },
          'WHATSAPP',
        ),
      prompt.commandId,
    );
  }

  private async identify(event: ShortcutEvent): Promise<Identity | undefined> {
    try {
      const identity = await this.access.resolve(event.number);
      const { role } = identity.actor;
      if (role !== 'EMPLOYEE' && identity.memberships.length)
        return { ...identity, actor: { ...identity.actor, role } };
    } catch (error) {
      if (!identityUnavailable(error)) throw error;
    }
  }

  private async requireCurrentBinding(
    manager: EntityManager,
    scope: WorkScope,
    actor: Actor,
    sender: ShortcutParticipant,
    number: string,
  ) {
    if (scope.employeeId !== sender.employeeId)
      throw new ShortcutRejection(actorChanged);
    await this.access.requireLockedBinding(manager, scope, actor, number);
  }

  private async offer(
    manager: EntityManager,
    scope: WorkScope,
    sender: ShortcutParticipant,
    event: ShortcutEvent,
    result: ShortcutResolution,
    binding: ShortcutActorBinding,
    draft: ShortcutDraft,
    intentKey: string,
  ) {
    const code =
      binding.role === 'ADMIN' ? result.candidates[0].placements[0].code : null;
    const current = await this.scopeService.placements(manager, scope, code);
    const allowed = new Set(current.placements.map(shortcutPlacementKey));
    if (
      !current.available ||
      result.candidates.some(
        ({ placements }) => !allowed.has(shortcutPlacementKey(placements[0])),
      )
    )
      throw new ShortcutRejection(actorChanged);

    const placements = [
      ...new Map(
        result.candidates.map(({ placements: [placement] }) => [
          shortcutPlacementKey(placement),
          placement,
        ]),
      ).values(),
    ];
    if (result.candidates.length <= 10) {
      const roster = await this.scopeService.roster(manager, scope, placements);
      const rosterKey = (
        employeeId: string,
        employeeRole: string,
        employeeName: string,
        placement: string,
      ) => JSON.stringify([employeeId, employeeRole, employeeName, placement]);
      const currentRoster = new Set(
        roster.rows.map((row) =>
          rosterKey(
            row.employeeId,
            row.employeeRole,
            row.employeeName,
            shortcutPlacementKey(row.placement),
          ),
        ),
      );
      if (
        !roster.complete ||
        result.candidates.some(
          (candidate) =>
            !currentRoster.has(
              rosterKey(
                candidate.employeeId,
                candidate.employeeRole,
                candidate.employeeName,
                shortcutPlacementKey(candidate.placements[0]),
              ),
            ),
        )
      )
        throw new ShortcutRejection(
          'The matching roster changed. Please resend the task shortcut.',
        );
    }

    const maskedPhones =
      binding.role === 'SUPERVISOR' && result.candidates.length <= 10
        ? await this.scopeService.maskedRecipientPhones(
            manager,
            scope.companyId,
            result.candidates.map(({ employeeId }) => employeeId),
          )
        : new Map<string, string>();
    const menu = shortcutMenu(result, maskedPhones);
    const pending = menu
      ? pendingShortcutContext(binding, draft, menu.offers, Date.now())
      : undefined;
    const commandId = await recordShortcutEvent(
      manager,
      sender,
      event,
      'INBOUND_MESSAGE',
      {
        version: 1,
        purpose: shortcutCommandPurpose,
        ...pending,
        intentKey,
        ...evidence(binding),
      },
    );
    if (!commandId) return;
    if (pending)
      await replacePendingShortcuts(
        manager,
        sender,
        event,
        binding,
        intentKey,
        commandId,
      );
    return queueShortcutReply(
      manager,
      sender,
      event,
      commandId,
      menu ? { list: menu.list } : { text: refineSelection },
      Math.min(
        pending?.expiresAt ?? Infinity,
        event.timestamp + customerServiceWindowMs,
      ),
      {
        actor: binding,
        ...(menu
          ? {
              listScope: {
                code,
                placements: placements.map(shortcutPlacementKey),
              },
            }
          : {}),
      },
    );
  }

  private async assign(
    manager: EntityManager,
    scope: WorkScope,
    actor: Actor,
    sender: ShortcutParticipant,
    event: ShortcutEvent,
    commandId: string,
    responseEventId: string,
    draft: ShortcutDraft,
    target: ShortcutTarget,
    binding: ShortcutActorBinding,
    enqueue: Enqueue,
  ) {
    const recipient = await this.scopeService.lockedRecipient(
      manager,
      scope,
      actor.id,
      target.placement,
      target.employeeId,
      target.employeeRole,
    );
    if (!recipient) throw new ShortcutRejection(recipientChanged);

    const task = await this.tasks.createInCompany(
      manager,
      actor,
      scope,
      {
        title: draft.title,
        dueDate: draft.dueAt,
        isImportant: draft.isImportant,
        shopId: target.placement.shopId,
        departmentId: target.placement.departmentId,
        assignedEmployeeIds: [target.employeeId],
      },
      commandId,
      enqueue,
    );
    await linkShortcutTask(manager, scope.companyId, commandId, task.id);
    if (responseEventId !== commandId)
      await linkShortcutTask(
        manager,
        scope.companyId,
        responseEventId,
        task.id,
      );
    const assigneeName =
      shortcutDisplayField(recipient.name) || 'the selected person';
    const dueDisplay = draft.dueAt
      ? formatShortcutDeadline(new Date(draft.dueAt))
      : 'Not set';
    return queueShortcutReply(
      manager,
      sender,
      event,
      responseEventId,
      {
        text: `Task assigned to ${assigneeName}.\nTask: ${draft.title}\nDue date: ${dueDisplay}`,
      },
      event.timestamp + customerServiceWindowMs,
      { taskId: task.id, actor: binding },
    );
  }

  private async run(
    event: ShortcutEvent,
    kind: ShortcutEventKind,
    sender: ShortcutParticipant,
    write: () => Promise<ShortcutDelivery | undefined>,
    commandId?: string,
  ) {
    let delivery: ShortcutDelivery | undefined;
    try {
      delivery = await write();
    } catch (error) {
      // A notifier can fail after the shared task transaction has already committed.
      if (await this.resume(event)) return;
      const text =
        error instanceof ShortcutRejection
          ? error.message
          : error instanceof ForbiddenException ||
              error instanceof UnauthorizedException
            ? actorChanged
            : assignmentFailed;
      if (text === assignmentFailed)
        this.logger.error('WhatsApp shortcut task transaction failed.');
      await this.reject(event, kind, sender, text, commandId);
      return;
    }
    if (delivery) await this.dispatch(event, delivery);
    else await this.resume(event);
  }

  private async reject(
    event: ShortcutEvent,
    kind: ShortcutEventKind,
    sender: ShortcutParticipant,
    text: string,
    commandId?: string,
  ) {
    const db = await this.core.db();
    // Rejections carry no task or candidate data. The participant is a bound sender
    // or the original sender of a verified menu, including a subsequently revoked account.
    const delivery = await db.transaction(async (manager) => {
      const id = await recordShortcutEvent(
        manager,
        sender,
        event,
        kind,
        { purpose: shortcutRejectionPurpose },
        commandId,
      );
      if (id)
        return queueShortcutReply(
          manager,
          sender,
          event,
          id,
          { text },
          event.timestamp + customerServiceWindowMs,
        );
    });
    if (delivery) await this.dispatch(event, delivery);
    else await this.resume(event);
  }

  private async resume(event: ShortcutEvent) {
    const replay = await shortcutReplay(await this.core.db(), event);
    if (!replay) return false;
    if (replay.taskId && replay.actor) {
      const identity = await this.identify(event);
      const membership =
        identity && currentMembership(identity, replay.companyId, replay.actor);
      if (membership && membership.employeeId === replay.actor.employeeId) {
        try {
          await this.tasks.resumeWhatsAppAssignmentNotifications(
            identity.actor,
            replay.companyId,
            replay.taskId,
          );
        } catch {
          this.logger.warn(
            'WhatsApp shortcut assignment notification recovery did not complete.',
          );
        }
      }
    }
    if (replay.deliveryId)
      await this.dispatch(event, {
        id: replay.deliveryId,
        companyId: replay.companyId,
      });
    return true;
  }

  private async dispatch(event: ShortcutEvent, delivery: ShortcutDelivery) {
    const db = await this.core.db();
    const claim = await db.transaction((manager) =>
      claimShortcutReply(manager, event, delivery),
    );
    if (!claim) return;
    const { payload } = claim;
    let result: SendResult | undefined;
    try {
      if (
        !payload ||
        typeof payload !== 'object' ||
        !('list' in payload
          ? validDashboardInteractive(payload.list)
          : typeof payload.text === 'string' &&
            payload.text.trim() &&
            payload.text.length <= 4096)
      )
        result = { state: 'FAILED', code: 'SHORTCUT_REPLY_INVALID_PAYLOAD' };
      else if (Date.now() >= claim.notAfter)
        result = { state: 'FAILED', code: 'SHORTCUT_REPLY_EXPIRED' };
      else if (event.channel !== process.env.WHATSAPP_PHONE_NUMBER_ID?.trim())
        result = { state: 'FAILED', code: 'WHATSAPP_CHANNEL_CHANGED' };
      else if (
        claim.actor &&
        !(await this.canDeliver(
          event,
          delivery.companyId,
          claim.actor,
          claim.listScope,
        ))
      )
        result = { state: 'FAILED', code: 'SHORTCUT_ACTOR_CHANGED' };
    } catch {
      result = { state: 'FAILED', code: 'SHORTCUT_REPLY_CHECK_FAILED' };
    }
    if (!result) {
      try {
        result =
          'list' in payload
            ? await this.meta.sendInteractive(event.number, payload.list)
            : await this.meta.sendText(event.number, payload.text);
      } catch {
        result = { state: 'UNCERTAIN', code: 'SHORTCUT_REPLY_OUTCOME_UNKNOWN' };
      }
    }
    await finishShortcutReply(db, delivery, claim.token, result);
  }

  private async canDeliver(
    event: ShortcutEvent,
    companyId: string,
    expected: ShortcutActorBinding,
    listScope?: { code: ShortcutCode | null; placements: string[] },
  ) {
    const identity = await this.identify(event);
    const membership =
      identity && currentMembership(identity, companyId, expected);
    if (!membership || membership.employeeId !== expected.employeeId)
      return false;
    if (!listScope) return true;
    try {
      return await this.access.scoped(
        event.number,
        companyId,
        async (manager, scope, actor) => {
          if (
            actor.id !== expected.userId ||
            actor.role !== expected.role ||
            actor.auth_version !== expected.authVersion ||
            scope.employeeId !== expected.employeeId
          )
            return false;
          const current = await this.scopeService.placements(
            manager,
            scope,
            listScope.code,
          );
          const allowed = new Set(current.placements.map(shortcutPlacementKey));
          return (
            current.available &&
            listScope.placements.every((key) => allowed.has(key))
          );
        },
      );
    } catch (error) {
      if (!identityUnavailable(error)) throw error;
      return false;
    }
  }
}
