import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { id } from '../core/core.service';
import { validatePagination } from './dashboard-cursor';
import { dashboardDay } from './whatsapp-dashboard.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { WhatsAppDashboardMessageService } from './whatsapp-dashboard-message.service';
import { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import type {
  WhatsAppInboundText,
  WhatsAppRoutingResult,
} from './whatsapp-command-router.service';
import {
  interactiveLabel,
  type DashboardInteractive,
} from './dashboard-interactive';
import {
  dashboardOptionPattern,
  dashboardOptionToken,
  isReplacedDashboardOption,
  nextDashboardTokenScope,
  type DashboardAction,
  type DashboardContext,
  type DashboardEventClaim,
  type DashboardIdentity,
  type DashboardOffer,
  type DashboardSession,
  type DashboardTokenScope,
} from './dashboard-session';
import { WhatsAppDashboardSessionStore } from './whatsapp-dashboard-session.store';
import {
  WhatsAppDashboardNavigationViewService,
  type DashboardScreen,
} from './whatsapp-dashboard-navigation-view.service';

export type WhatsAppDashboardInteraction = Omit<WhatsAppInboundText, 'body'> & {
  replyId: string;
  contextId: string;
  replyType: 'list_reply' | 'button_reply';
};
class DashboardReplacedException extends NotFoundException {}
const handledError = (error: unknown) =>
  error instanceof BadRequestException ||
  error instanceof ForbiddenException ||
  error instanceof UnauthorizedException ||
  error instanceof NotFoundException;

@Injectable()
export class WhatsAppDashboardNavigationService {
  private readonly logger = new Logger(WhatsAppDashboardNavigationService.name);
  constructor(
    private readonly access: WhatsAppDashboardAccessService,
    private readonly store: WhatsAppDashboardSessionStore,
    private readonly screens: WhatsAppDashboardNavigationViewService,
    private readonly formatter: WhatsAppDashboardMessageService,
    private readonly replies: WhatsAppDashboardReplyService,
  ) {}

  async text(
    event: WhatsAppInboundText,
    routed: WhatsAppRoutingResult,
  ): Promise<boolean> {
    if (routed.kind !== 'dashboard' && routed.kind !== 'navigation')
      return false;
    if (!(await this.store.available())) return false; // Preserve Phase 4 until the additive migration is deployed.
    return this.run(
      event,
      routed.kind === 'dashboard'
        ? { date: routed.date, status: routed.status, rootSummary: routed }
        : { action: { type: routed.action } },
    );
  }

  async interactive(event: WhatsAppDashboardInteraction): Promise<void> {
    const inbound: WhatsAppInboundText = { ...event, body: '' };
    if (!(await this.store.available())) {
      await this.replies.submitNavigation(
        inbound,
        this.formatter.error('INVALID_CONTEXT')[0],
      );
      return;
    }
    await this.run(inbound, { interaction: event });
  }

  private async run(
    event: WhatsAppInboundText,
    input: {
      date?: string;
      status?: 'ALL' | 'PENDING' | 'COMPLETED';
      action?: DashboardAction;
      interaction?: WhatsAppDashboardInteraction;
      rootSummary?: Extract<WhatsAppRoutingResult, { kind: 'dashboard' }>;
    },
  ): Promise<boolean> {
    let who: DashboardIdentity | undefined;
    let claim: DashboardEventClaim | undefined;
    try {
      const { actor, memberships } = await this.access.resolve(event.number);
      who = {
        key: createHash('sha256')
          .update(JSON.stringify([event.channel, event.number, actor.id]))
          .digest('hex'),
        userId: actor.id,
        role: actor.role,
        authVersion: actor.auth_version,
      };
      claim = await this.store.claim(who, event.messageId);
      if (!claim) return true;
      const session = await this.store.load(who);
      const recoveringPrepared = claim.preparedVersion !== null;
      const reset = !recoveringPrepared && input.date !== undefined;
      this.rejectReplaced(session, who, input.interaction);
      let next: DashboardContext;
      let chosenAction: DashboardAction | undefined;
      if (recoveringPrepared) {
        this.validSession(session, who);
        if (session.version !== claim.preparedVersion)
          throw new NotFoundException();
        // PREPARED committed this transition already. Re-render that exact
        // context with fresh authorization, never apply NEXT/BACK/reset twice.
        next = structuredClone(session.context);
      } else if (reset)
        next = {
          level: actor.role === 'ADMIN' ? 'COMPANIES' : 'SECTIONS',
          date: dashboardDay(input.date).date,
          status: input.status ?? 'ALL',
          view: actor.role === 'ADMIN' ? 'ALL' : undefined,
          page: 1,
          choicePage: 1,
          trail: [],
        };
      else {
        this.validSession(session, who);
        let action = input.action;
        if (input.interaction) {
          const { replyId, contextId, replyType } = input.interaction;
          const offered = session.offers.find(
            (option) =>
              option.token === replyId && option.messageId === contextId,
          );
          if (
            !dashboardOptionPattern.test(replyId) ||
            !offered ||
            (replyType === 'button_reply') !==
              ['NEXT', 'PREVIOUS', 'BACK'].includes(offered.action.type)
          )
            throw new NotFoundException();
          action = offered.action;
        } else if (
          !session.offers.some(
            (option) => option.action.type === action?.type && option.messageId,
          )
        ) {
          const message =
            action?.type === 'BACK' && !session.context.trail.length
              ? 'You are at the dashboard root.'
              : 'No more results in that direction.';
          await this.emit(event, who, claim, undefined, [message]);
          return true;
        }
        chosenAction = action;
        next = this.transition(session.context, action);
      }
      const screen = await this.screens.render(
        event.number,
        actor,
        memberships,
        next,
        reset ? input.rootSummary : undefined,
      );
      if (
        !reset &&
        ['NEXT', 'PREVIOUS'].includes(chosenAction?.type) &&
        (next.level === 'TASKS'
          ? screen.context.page !== next.page
          : screen.context.choicePage !== next.choicePage)
      ) {
        await this.emit(event, who, claim, undefined, [
          'No more results in that direction.',
        ]);
        return true;
      }
      const tokenScope = nextDashboardTokenScope(session, reset);
      const { offers, parts } = this.messages(screen, tokenScope);
      const version = await this.store.commit(
        who,
        event.messageId,
        session?.version ?? 0,
        screen.context,
        offers,
        reset,
        claim,
        tokenScope,
      );
      if (version === undefined) {
        if (input.interaction)
          this.rejectReplaced(
            await this.store.load(who),
            who,
            input.interaction,
          );
        throw new NotFoundException();
      }
      await this.emit(event, who, claim, version, [...screen.texts, ...parts]);
      return true;
    } catch (error) {
      if (!handledError(error)) {
        // Unknown delivery outcomes are never automatically resent on a duplicate webhook.
        if (who && claim)
          await this.store
            .outcome(
              who,
              event.messageId,
              'UNCERTAIN',
              0,
              claim,
              'DASHBOARD_PROCESSING_ERROR',
            )
            .catch(() => {});
        this.logger.warn({
          event: 'WhatsApp dashboard navigation failed',
          code: 'DASHBOARD_PROCESSING_ERROR',
        });
        throw error;
      }
      const messages = this.formatter.error(
        error instanceof DashboardReplacedException
          ? 'REPLACED'
          : error instanceof ForbiddenException ||
              error instanceof UnauthorizedException
            ? 'UNAUTHORIZED'
            : 'INVALID_CONTEXT',
      );
      if (who && claim) await this.emit(event, who, claim, undefined, messages);
      else await this.replies.submitNavigation(event, messages[0]);
      return true;
    }
  }

  private rejectReplaced(
    session: DashboardSession | undefined,
    who: DashboardIdentity,
    interaction?: WhatsAppDashboardInteraction,
  ) {
    if (
      interaction &&
      session?.role === who.role &&
      session.authVersion === who.authVersion &&
      isReplacedDashboardOption(
        session.tokenScope,
        interaction.replyId,
        interaction.contextId,
      )
    )
      throw new DashboardReplacedException();
  }

  private validSession(
    session: DashboardSession | undefined,
    who: DashboardIdentity,
  ): asserts session is DashboardSession {
    const reject = () => {
      throw new NotFoundException();
    };
    const record = (value: unknown) =>
      value !== null && typeof value === 'object' && !Array.isArray(value);
    const positive = (value: number) =>
      Number.isSafeInteger(value) && value > 0;
    const statuses = ['ALL', 'PENDING', 'COMPLETED'];
    const roleViews = {
      ADMIN: ['ALL'],
      SUPERVISOR: ['MY_TASKS', 'ASSIGNED_TASKS'],
      EMPLOYEE: ['FROM_ADMIN', 'FROM_SUPERVISOR', 'ALL_MY_TASKS'],
    };
    if (
      !session ||
      !positive(session.version) ||
      session.expired !== false ||
      (Object.prototype.toString.call(session.expiresAt) !== '[object Date]' &&
        typeof session.expiresAt !== 'string') ||
      !Number.isFinite(new Date(session.expiresAt).valueOf()) ||
      session.role !== who.role ||
      session.authVersion !== who.authVersion ||
      !positive(session.authVersion) ||
      !Object.prototype.hasOwnProperty.call(roleViews, session.role) ||
      !record(session.context) ||
      !Array.isArray(session.offers) ||
      session.offers.length > 10 ||
      !Array.isArray(session.context?.trail) ||
      session.context.trail.length > 5
    )
      reject();
    const admin = session.role === 'ADMIN';
    const hierarchy = admin
      ? ['COMPANIES', 'SUBCATEGORIES', 'DEPARTMENTS', 'TASKS', 'DETAIL']
      : ['SECTIONS', 'STATUS', 'TASKS', 'DETAIL'];
    const frames = [...session.context.trail, session.context];
    const keys = [
      'level',
      'date',
      'status',
      'view',
      'companyId',
      'subcategoryId',
      'departmentId',
      'taskId',
      'page',
      'choicePage',
      'pagination',
    ];
    const ids = [
      'companyId',
      'subcategoryId',
      'departmentId',
      'taskId',
    ] as const;
    for (const [index, frame] of frames.entries()) {
      if (
        !record(frame) ||
        index >= hierarchy.length ||
        frame.level !== hierarchy[index] ||
        Object.keys(frame).some(
          (key) =>
            !keys.includes(key) &&
            !(key === 'trail' && frame === session.context),
        ) ||
        typeof frame.date !== 'string'
      )
        reject();
      dashboardDay(frame.date);
      if (frame.level === 'TASKS')
        validatePagination(frame.pagination, frame.page);
      else if (frame.pagination !== undefined) reject();
      if (
        !positive(frame.page) ||
        !positive(frame.choicePage) ||
        !statuses.includes(frame.status) ||
        (frame.level !== 'TASKS' && frame.page !== 1) ||
        (['TASKS', 'DETAIL', 'SECTIONS'].includes(frame.level) &&
          frame.choicePage !== 1) ||
        (frame.level === 'SECTIONS'
          ? frame.view !== undefined
          : !roleViews[session.role].includes(frame.view))
      )
        reject();
      const required = admin
        ? ids.slice(0, index)
        : ids.filter((key) =>
            key === 'companyId' ? index === 3 : key === 'taskId' && index === 3,
          );
      for (const key of ids) {
        if (required.includes(key)) {
          if (
            admin &&
            frame[key] === null &&
            ['subcategoryId', 'departmentId'].includes(key)
          ) {
            if (key === 'departmentId' && frame.subcategoryId !== null)
              reject();
            continue;
          }
          if (typeof frame[key] !== 'string') reject();
          id(frame[key]);
        } else if (frame[key] !== undefined) reject();
      }
      const previous = frames[index - 1];
      if (
        previous &&
        (frame.date !== previous.date ||
          (previous.view !== undefined && frame.view !== previous.view) ||
          (previous.level !== 'STATUS' && frame.status !== previous.status) ||
          ids.some(
            (key) =>
              previous[key] !== undefined && frame[key] !== previous[key],
          ))
      )
        reject();
    }

    const selection = {
      COMPANIES: 'COMPANY',
      SUBCATEGORIES: 'SUBCATEGORY',
      DEPARTMENTS: 'DEPARTMENT',
      SECTIONS: 'SECTION',
      STATUS: 'STATUS',
      TASKS: 'TASK',
      DETAIL: undefined,
    };
    const tokens = new Set<string>();
    const controls = new Set<string>();
    let choices = 0;
    for (const option of session.offers) {
      if (
        !record(option) ||
        typeof option.token !== 'string' ||
        !dashboardOptionPattern.test(option.token) ||
        tokens.has(option.token) ||
        !record(option.action) ||
        (option.messageId !== undefined &&
          (typeof option.messageId !== 'string' ||
            !/^\S{1,255}$/.test(option.messageId)))
      )
        reject();
      tokens.add(option.token);
      const action = option.action;
      const actionKeys = ['type'];
      if (['NEXT', 'PREVIOUS', 'BACK'].includes(action.type)) {
        if (
          controls.has(action.type) ||
          (action.type === 'BACK'
            ? !session.context.trail.length
            : ['DETAIL', 'SECTIONS'].includes(session.context.level)) ||
          (action.type === 'PREVIOUS' &&
            (session.context.level === 'TASKS'
              ? session.context.page
              : session.context.choicePage) === 1)
        )
          reject();
        controls.add(action.type);
      } else {
        if (action.type !== selection[session.context.level] || ++choices > 5)
          reject();
        if (action.type === 'SECTION') {
          if (!roleViews[session.role].includes(action.view)) reject();
          actionKeys.push('view');
        } else if (action.type === 'STATUS') {
          if (!statuses.includes(action.status)) reject();
          actionKeys.push('status');
        } else {
          const key = {
            COMPANY: 'companyId',
            SUBCATEGORY: 'subcategoryId',
            DEPARTMENT: 'departmentId',
            TASK: 'taskId',
          }[action.type];
          if (!key) reject();
          if (
            action[key] === null &&
            admin &&
            ['SUBCATEGORY', 'DEPARTMENT'].includes(action.type)
          ) {
            if (
              action.type === 'DEPARTMENT' &&
              session.context.subcategoryId !== null
            )
              reject();
          } else {
            if (typeof action[key] !== 'string') reject();
            id(action[key]);
          }
          actionKeys.push(key);
          if (action.type === 'TASK' && action.companyId !== undefined) {
            id(action.companyId);
            if (admin && action.companyId !== session.context.companyId)
              reject();
            actionKeys.push('companyId');
          } else if (action.type === 'TASK' && !admin) reject();
        }
      }
      if (Object.keys(action).some((key) => !actionKeys.includes(key)))
        reject();
    }
  }

  private transition(
    current: DashboardContext,
    action: DashboardAction,
  ): DashboardContext {
    const next = structuredClone(current);
    if (!action) throw new NotFoundException();
    if (action.type === 'BACK') {
      const previous = next.trail.pop();
      if (!previous) throw new NotFoundException();
      return { ...previous, trail: next.trail };
    }
    if (action.type === 'NEXT' || action.type === 'PREVIOUS') {
      if (next.level === 'TASKS') {
        validatePagination(next.pagination, next.page);
        if (action.type === 'NEXT') {
          if (!next.pagination.next) throw new NotFoundException();
          next.pagination.anchors.push(next.pagination.next);
        } else next.pagination.anchors.pop();
        delete next.pagination.next;
      }
      const field = next.level === 'TASKS' ? 'page' : 'choicePage';
      next[field] += action.type === 'NEXT' ? 1 : -1;
      if (next[field] < 1 || next.level === 'DETAIL')
        throw new NotFoundException();
      return next;
    }
    const { trail, ...frame } = current;
    next.trail = [...trail, frame];
    next.page = next.choicePage = 1;
    if (action.type === 'COMPANY' && current.level === 'COMPANIES') {
      next.companyId = id(action.companyId);
      next.level = 'SUBCATEGORIES';
    } else if (
      action.type === 'SUBCATEGORY' &&
      current.level === 'SUBCATEGORIES'
    ) {
      next.subcategoryId =
        action.subcategoryId === null ? null : id(action.subcategoryId);
      next.level = 'DEPARTMENTS';
    } else if (
      action.type === 'DEPARTMENT' &&
      current.level === 'DEPARTMENTS'
    ) {
      next.departmentId =
        action.departmentId === null ? null : id(action.departmentId);
      next.level = 'TASKS';
    } else if (action.type === 'SECTION' && current.level === 'SECTIONS') {
      next.view = action.view;
      next.level = 'STATUS';
    } else if (action.type === 'STATUS' && current.level === 'STATUS') {
      next.status = action.status;
      next.level = 'TASKS';
    } else if (action.type === 'TASK' && current.level === 'TASKS') {
      if (action.companyId !== undefined) next.companyId = id(action.companyId);
      next.taskId = id(action.taskId);
      delete next.pagination;
      next.level = 'DETAIL';
    } else throw new NotFoundException();
    return next;
  }

  private messages(screen: DashboardScreen, tokenScope: DashboardTokenScope) {
    const offers: DashboardOffer[] = [];
    const parts: { payload: DashboardInteractive; tokens: string[] }[] = [];
    const make = (action: DashboardAction) => {
      const token = dashboardOptionToken(tokenScope);
      offers.push({ token, action });
      return token;
    };
    if (screen.choices.length) {
      const rows = screen.choices.map((choice) => ({
        id: make(choice.action),
        title: interactiveLabel(choice.title, 24),
        ...(choice.description
          ? { description: interactiveLabel(choice.description, 72) }
          : {}),
      }));
      parts.push({
        payload: {
          type: 'list',
          body: { text: 'Choose a dashboard option.' },
          action: {
            button: 'Choose',
            sections: [{ title: 'Dashboard', rows }],
          },
        },
        tokens: rows.map((row) => row.id),
      });
    }
    if (screen.controls.length) {
      const buttons = screen.controls.map((choice) => ({
        type: 'reply' as const,
        reply: { id: make(choice.action), title: choice.title },
      }));
      parts.push({
        payload: {
          type: 'button',
          body: { text: 'Dashboard navigation' },
          action: { buttons },
        },
        tokens: buttons.map((button) => button.reply.id),
      });
    }
    return { offers, parts };
  }

  private async emit(
    event: WhatsAppInboundText,
    who: DashboardIdentity,
    claim: DashboardEventClaim,
    version: number | undefined,
    parts: (string | { payload: DashboardInteractive; tokens: string[] })[],
  ) {
    if (!(await this.store.sending(who, event.messageId, claim))) return;
    let submitted = 0;
    for (const part of parts) {
      const current =
        version === undefined ? undefined : await this.store.load(who);
      if (
        version !== undefined &&
        (current?.version !== version || current.expired)
      ) {
        await this.store.outcome(
          who,
          event.messageId,
          'UNCERTAIN',
          submitted,
          claim,
          'DASHBOARD_CONTEXT_REPLACED',
        );
        return;
      }
      const result = await this.replies.submitNavigation(
        event,
        typeof part === 'string' ? part : part.payload,
      );
      if (result.state !== 'SUBMITTED') {
        await this.store.outcome(
          who,
          event.messageId,
          result.state,
          submitted,
          claim,
          result.code,
        );
        return;
      }
      submitted++;
      await this.store.progress(who, event.messageId, submitted, claim);
      if (typeof part !== 'string' && version !== undefined)
        await this.store.offered(who, version, part.tokens, result.messageId);
    }
    await this.store.outcome(
      who,
      event.messageId,
      'SUBMITTED',
      submitted,
      claim,
    );
  }
}
