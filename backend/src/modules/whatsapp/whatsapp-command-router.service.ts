import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Actor } from '../core/core.service';
import type { DailyTaskReportCode } from '../report/daily-task-report-data';
import {
  parseDashboardCommand,
  type DashboardNavigation,
  type DashboardQueryCommand,
} from './dashboard-command';
import {
  WhatsAppDashboardAccessService,
  type DashboardMembership,
} from './whatsapp-dashboard-access.service';
import {
  dashboardDay,
  WhatsAppDashboardService,
  type DashboardView,
} from './whatsapp-dashboard.service';
import { hasTaskShortcutMarker } from './whatsapp-task-shortcut.parser';

export type WhatsAppInboundText = {
  channel: string;
  messageId: string;
  number: string;
  timestamp: number;
  body: string;
};
type DashboardSender = {
  number: string;
  userId: string;
  role: Actor['role'];
  memberships: DashboardMembership[];
};
export type WhatsAppRoutingResult =
  | { kind: 'unhandled' }
  | { kind: 'invalid'; reason: 'INVALID_COMMAND' | 'INVALID_DATE' }
  | { kind: 'rejected'; reason: 'AUTHORIZATION_FAILED' }
  | { kind: 'navigation'; action: DashboardNavigation; sender: DashboardSender }
  | {
      kind: 'dashboard';
      command: DashboardQueryCommand;
      date: string;
      status: 'ALL' | 'PENDING' | 'COMPLETED';
      sender: DashboardSender;
      views: {
        view: DashboardView;
        companies: Awaited<ReturnType<WhatsAppDashboardService['companies']>>;
      }[];
    };
type WebhookRoutingResult =
  | WhatsAppRoutingResult
  | { kind: 'shortcut' }
  | { kind: 'report'; code: DailyTaskReportCode | null };

const roleViews: Record<Actor['role'], readonly DashboardView[]> = {
  ADMIN: ['ALL'],
  SUPERVISOR: ['MY_TASKS', 'ASSIGNED_TASKS'],
  EMPLOYEE: ['FROM_ADMIN', 'FROM_SUPERVISOR', 'ALL_MY_TASKS'],
};

@Injectable()
export class WhatsAppCommandRouterService {
  constructor(
    private readonly access: WhatsAppDashboardAccessService,
    private readonly dashboard: WhatsAppDashboardService,
  ) {}

  async routeWebhook(
    event: WhatsAppInboundText,
  ): Promise<WebhookRoutingResult> {
    const routed = await this.route(event);
    if (routed.kind !== 'unhandled') return routed;
    const body = event.body.trim();
    if (
      // The legacy service owns the standalone uppercase TASK heading.
      body.split(/\r?\n/, 1)[0].trim() !== 'TASK' &&
      hasTaskShortcutMarker(event.body)
    )
      return { kind: 'shortcut' };
    const report = /^([A-Z0-9_-]{1,32}) REPORT$/.exec(body.toUpperCase());
    if (report) {
      const code = report[1];
      return {
        kind: 'report',
        code: code === 'PSA' || code === 'PDC' || code === 'AN' ? code : null,
      };
    }
    return routed;
  }

  // Only the validated webhook calls this entry point. No outbound transport or session state.
  async route(event: WhatsAppInboundText): Promise<WhatsAppRoutingResult> {
    const command = parseDashboardCommand(event.body);
    if (command.kind === 'unhandled' || command.kind === 'invalid')
      return command;
    try {
      const { actor, memberships } = await this.access.resolve(event.number);
      const allowedViews = roleViews[actor.role];
      if (!allowedViews || !memberships.length) throw new ForbiddenException();
      const sender: DashboardSender = {
        number: event.number,
        userId: actor.id,
        role: actor.role,
        memberships,
      };
      if (command.kind === 'navigation')
        return { kind: 'navigation', action: command.action, sender };
      // Freeze today's India date once across all memberships and role views.
      const date = dashboardDay(command.date).date;
      const views: Extract<
        WhatsAppRoutingResult,
        { kind: 'dashboard' }
      >['views'] = [];
      for (const view of allowedViews) {
        // Phase 2 reauthorizes each company transaction, including role and phone changes.
        const companies = await this.dashboard.companies(event.number, {
          date,
          status: command.status,
          view,
        });
        views.push({ view, companies });
      }
      return {
        kind: 'dashboard',
        command: command.command,
        date,
        status: command.status,
        sender,
        views,
      };
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof ForbiddenException ||
        error instanceof UnauthorizedException
      )
        return { kind: 'rejected', reason: 'AUTHORIZATION_FAILED' };
      // Operational failures retain existing webhook retry/error handling.
      throw error;
    }
  }
}
