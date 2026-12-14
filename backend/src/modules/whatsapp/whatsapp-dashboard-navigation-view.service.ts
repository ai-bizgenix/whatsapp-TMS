import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Actor } from '../core/core.service';
import type { DashboardMembership } from './whatsapp-dashboard-access.service';
import {
  WhatsAppDashboardService,
  type DashboardFilter,
  type DashboardView,
} from './whatsapp-dashboard.service';
import { WhatsAppDashboardMessageService } from './whatsapp-dashboard-message.service';
import type { DashboardAction, DashboardContext } from './dashboard-session';
import type { WhatsAppRoutingResult } from './whatsapp-command-router.service';

export type DashboardChoice = {
  title: string;
  description?: string;
  action: DashboardAction;
};
export type DashboardScreen = {
  context: DashboardContext;
  texts: string[];
  choices: DashboardChoice[];
  controls: DashboardChoice[];
};
const views: Record<Actor['role'], DashboardView[]> = {
  ADMIN: ['ALL'],
  SUPERVISOR: ['MY_TASKS', 'ASSIGNED_TASKS'],
  EMPLOYEE: ['FROM_ADMIN', 'FROM_SUPERVISOR', 'ALL_MY_TASKS'],
};
export const dashboardViewLabel = (view: DashboardView) =>
  view.replace(/_/g, ' ');

@Injectable()
export class WhatsAppDashboardNavigationViewService {
  constructor(
    private readonly queries: WhatsAppDashboardService,
    private readonly formatter: WhatsAppDashboardMessageService,
  ) {}

  async render(
    number: string,
    actor: Actor,
    memberships: DashboardMembership[],
    input: DashboardContext,
    rootSummary?: Extract<WhatsAppRoutingResult, { kind: 'dashboard' }>,
  ): Promise<DashboardScreen> {
    const context = structuredClone(input);
    const filter: DashboardFilter = {
      date: context.date,
      status: context.status,
      view: context.view,
      subcategoryId: context.subcategoryId,
      departmentId: context.departmentId,
    };
    let texts: string[] = [];
    let choices: DashboardChoice[] = [];
    let hasNext = false;
    let hasPrevious = false;
    let hierarchyPaged = false;
    const companyName =
      memberships.find((m) => m.companyId === context.companyId)?.companyName ??
      'Unavailable';
    if (context.level === 'COMPANIES' || context.level === 'SECTIONS') {
      if ((context.level === 'COMPANIES') !== (actor.role === 'ADMIN'))
        throw new NotFoundException();
      // This value comes only from the current router invocation; it is never
      // cached or persisted. Re-resolved sender/membership context must match.
      const membershipKey = (rows: DashboardMembership[]) =>
        JSON.stringify(
          rows
            .map((m) => [m.companyId, m.employeeId, m.companyName])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        );
      const reuse =
        rootSummary &&
        rootSummary.date === context.date &&
        rootSummary.status === context.status &&
        rootSummary.sender.number === number &&
        rootSummary.sender.userId === actor.id &&
        rootSummary.sender.role === actor.role &&
        membershipKey(rootSummary.sender.memberships) ===
          membershipKey(memberships) &&
        rootSummary.views.length === views[actor.role].length &&
        rootSummary.views.every(
          (entry, index) =>
            entry.view === views[actor.role][index] &&
            JSON.stringify(entry.companies.map((c) => c.companyId).sort()) ===
              JSON.stringify(memberships.map((m) => m.companyId).sort()),
        );
      const summaries = reuse ? rootSummary.views : [];
      if (!reuse)
        for (const view of views[actor.role])
          summaries.push({
            view,
            companies: await this.queries.companies(number, {
              date: context.date,
              status: context.status,
              view,
            }),
          });
      texts = this.formatter.routing({
        kind: 'dashboard',
        command: 'ALL TASKS',
        date: context.date,
        status: context.status ?? 'ALL',
        sender: { number, userId: actor.id, role: actor.role, memberships },
        views: summaries,
      });
      choices =
        actor.role === 'ADMIN'
          ? summaries[0].companies.map((company) => ({
              title: company.companyName,
              description: `${company.total} tasks`,
              action: { type: 'COMPANY', companyId: company.companyId },
            }))
          : views[actor.role].map((view) => ({
              title: dashboardViewLabel(view),
              action: { type: 'SECTION', view },
            }));
    } else if (context.level === 'SUBCATEGORIES') {
      const page = await this.queries.hierarchyPage(
        number,
        context.companyId,
        context.level,
        filter,
        context.choicePage,
      );
      const rows = page.items;
      context.choicePage = page.page;
      hierarchyPaged = true;
      hasNext = page.page * 5 < page.total;
      hasPrevious = page.page > 1;
      texts = this.formatter.subcategories(companyName, rows, context);
      choices = rows.map((row) => ({
        title: row.name,
        description: `${row.total} tasks`,
        action: { type: 'SUBCATEGORY', subcategoryId: row.id },
      }));
    } else if (context.level === 'DEPARTMENTS') {
      const page = await this.queries.hierarchyPage(
        number,
        context.companyId,
        context.level,
        filter,
        context.choicePage,
      );
      const rows = page.items;
      context.choicePage = page.page;
      hierarchyPaged = true;
      hasNext = page.page * 5 < page.total;
      hasPrevious = page.page > 1;
      texts = this.formatter.departments(
        companyName,
        page.parentName,
        rows,
        context,
      );
      choices = rows.map((row) => ({
        title: row.name,
        description: `${row.total} tasks`,
        action: { type: 'DEPARTMENT', departmentId: row.id },
      }));
    } else if (context.level === 'STATUS') {
      if (actor.role === 'ADMIN' || !views[actor.role].includes(context.view))
        throw new NotFoundException();
      const companies = await this.queries.companies(number, {
        date: context.date,
        view: context.view,
        status: 'ALL',
      });
      texts = this.formatter.statusSummary(context.view, companies, context);
      choices = (['ALL', 'PENDING', 'COMPLETED'] as const).map((status) => ({
        title: status === 'ALL' ? 'ALL TASKS' : status + ' TASKS',
        action: { type: 'STATUS' as const, status },
      }));
      if (!companies.length) texts = this.formatter.error('NO_COMPANIES');
    } else if (context.level === 'TASKS') {
      const page = await this.queries.cursorPage(
        number,
        context.companyId,
        filter,
        context.page,
        context.pagination,
      );
      if (page.items.length > 5 || page.perPage !== 5)
        throw new BadRequestException('Invalid dashboard task page.');
      context.page = page.page;
      context.pagination = page.pagination;
      texts = this.formatter.taskList(page, {
        ...context,
        role: actor.role,
        view: context.view ?? 'ALL',
        departmentName: page.items[0]?.departmentName,
      });
      choices = page.items.map((task) => ({
        title: `${task.referenceId} ${task.title}`,
        description: task.status.replace(/_/g, ' '),
        action: { type: 'TASK', taskId: task.id, companyId: task.companyId },
      }));
      hasNext = !!page.pagination.next;
      hasPrevious = page.page > 1;
    } else if (context.level === 'DETAIL') {
      const parent = context.trail.at(-1);
      await this.queries.cursorPage(
        number,
        actor.role === 'ADMIN' ? context.companyId : undefined,
        filter,
        parent.page,
        parent.pagination,
      );
      texts = this.formatter.taskDetail(
        await this.queries.detail(
          number,
          context.companyId,
          context.taskId,
          filter,
        ),
      );
    } else throw new NotFoundException();

    if (
      !hierarchyPaged &&
      context.level !== 'TASKS' &&
      context.level !== 'DETAIL'
    ) {
      const last = Math.max(1, Math.ceil(choices.length / 5));
      context.choicePage = Math.min(context.choicePage, last);
      hasNext = context.choicePage < last;
      hasPrevious = context.choicePage > 1;
      choices = choices.slice(
        (context.choicePage - 1) * 5,
        context.choicePage * 5,
      );
    }
    const controls: DashboardChoice[] = [];
    if (hasPrevious)
      controls.push({ title: 'PREVIOUS', action: { type: 'PREVIOUS' } });
    if (hasNext) controls.push({ title: 'NEXT', action: { type: 'NEXT' } });
    if (context.trail.length)
      controls.push({ title: 'BACK', action: { type: 'BACK' } });
    return { context, texts, choices, controls };
  }
}
