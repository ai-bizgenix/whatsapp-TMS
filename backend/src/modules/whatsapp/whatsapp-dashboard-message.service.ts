import { Injectable } from '@nestjs/common';
import type { Actor } from '../core/core.service';
import type { DatabasePage } from '../core/database-page';
import type { WhatsAppRoutingResult } from './whatsapp-command-router.service';
import type {
  DashboardTask,
  DashboardView,
  WhatsAppDashboardService,
} from './whatsapp-dashboard.service';

type CompanySummary = Awaited<
  ReturnType<WhatsAppDashboardService['companies']>
>[number];
type Counts = Pick<
  CompanySummary,
  'total' | 'pending' | 'inProgress' | 'completed'
>;
export type DashboardHierarchyRow = Counts & { id: string; name: string };
export type DashboardMessageContext = {
  date: string;
  status?: 'ALL' | 'PENDING' | 'COMPLETED';
};
export type DashboardMessageError =
  | 'NO_COMPANIES'
  | 'NO_SUBCATEGORIES'
  | 'NO_DEPARTMENTS'
  | 'NO_TASKS'
  | 'NO_ASSIGNED_TASKS'
  | 'DETAIL_UNAVAILABLE'
  | 'UNAUTHORIZED'
  | 'INVALID_CONTEXT'
  | 'REPLACED'
  | 'UNAVAILABLE';

const labels: Record<DashboardView, string> = {
  ALL: 'ALL TASKS',
  MY_TASKS: 'MY TASKS',
  ASSIGNED_TASKS: 'ASSIGNED TASKS',
  FROM_ADMIN: 'FROM ADMIN',
  FROM_SUPERVISOR: 'FROM SUPERVISOR',
  ALL_MY_TASKS: 'ALL MY TASKS',
};
const statusLabels: Record<DashboardTask['status'], string> = {
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
};
const errors: Record<DashboardMessageError, string> = {
  NO_COMPANIES: 'No companies available.',
  NO_SUBCATEGORIES: 'No subcategories available.',
  NO_DEPARTMENTS: 'No departments available.',
  NO_TASKS: 'No tasks found.',
  NO_ASSIGNED_TASKS: 'No assigned tasks.',
  DETAIL_UNAVAILABLE: 'Task details unavailable.',
  UNAUTHORIZED: 'You do not have access to this dashboard selection.',
  INVALID_CONTEXT:
    'This dashboard context is invalid or expired. Send ALL TASKS to start again.',
  REPLACED:
    'This dashboard has been replaced by a newer request. Please use the latest dashboard message.',
  UNAVAILABLE: 'Dashboard unavailable. Please try again later.',
};

function value(input: unknown, fallback = 'Unavailable') {
  return typeof input === 'string' && input.trim() ? input : fallback;
}
function reference(task: DashboardTask) {
  return /^TSK-[A-Z0-9]{6}$/.test(task.referenceId ?? '')
    ? task.referenceId
    : 'Reference unavailable';
}
function dueDate(input: unknown) {
  if (!(input instanceof Date) && typeof input !== 'string')
    return 'Unavailable';
  const date = new Date(input);
  if (!Number.isFinite(date.valueOf())) return 'Unavailable';
  return (
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(date) + ' (Asia/Kolkata)'
  );
}
function selectedDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Unavailable';
  const parsed = new Date(date + 'T00:00:00Z');
  if (
    !Number.isFinite(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== date
  )
    return 'Unavailable';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
    .format(parsed)
    .toUpperCase();
}
function countsValid(counts: Counts) {
  return (
    counts &&
    [counts.total, counts.pending, counts.inProgress, counts.completed].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  );
}
function countsText(counts: Counts) {
  return countsValid(counts)
    ? `Total: ${counts.total} | Pending: ${counts.pending} | In progress: ${counts.inProgress} | Completed: ${counts.completed}`
    : 'Counts unavailable.';
}

// Preserve every character, including the full description. The limit uses UTF-16
// length conservatively and never cuts a surrogate pair. Numbering makes missing parts visible.
export function dashboardTextParts(text: string): string[] {
  if (!text) return [errors.UNAVAILABLE];
  if (text.length <= 4096) return [text];
  const digits = String(text.length).length;
  const capacity =
    4096 - `[Part ${'9'.repeat(digits)}/${'9'.repeat(digits)}]\n`.length;
  const parts: string[] = [];
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + capacity, text.length);
    const newline = text.lastIndexOf('\n', end - 1);
    if (newline > start + capacity / 2) end = newline + 1;
    if (
      end < text.length &&
      /[\uD800-\uDBFF]/.test(text[end - 1]) &&
      /[\uDC00-\uDFFF]/.test(text[end])
    )
      end--;
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts.map((part, i) => `[Part ${i + 1}/${parts.length}]\n${part}`);
}

@Injectable()
export class WhatsAppDashboardMessageService {
  // Inputs must be the authorized Phase 2/3 results. This formatter does no reads or authorization.
  routing(result: WhatsAppRoutingResult): string[] {
    if (result.kind === 'unhandled') return [];
    if (result.kind === 'rejected') return this.error('UNAUTHORIZED');
    if (result.kind === 'invalid')
      return [
        result.reason === 'INVALID_DATE'
          ? 'Use a valid date: ALL TASKS DD MMM YYYY (for example, ALL TASKS 02 DEC 2026).'
          : 'Invalid dashboard command. Use ALL TASKS, PENDING TASKS or COMPLETED TASKS.',
      ];
    if (result.kind === 'navigation')
      return [
        'Navigation will be available through the dashboard navigation flow. No page has changed.',
      ];
    const heading = this.heading(result);
    const role = result.sender.role;
    const views: DashboardView[] =
      role === 'ADMIN'
        ? ['ALL']
        : role === 'SUPERVISOR'
          ? ['MY_TASKS', 'ASSIGNED_TASKS']
          : ['FROM_ADMIN', 'FROM_SUPERVISOR', 'ALL_MY_TASKS'];
    const sections = views.map((view) => {
      const companies = result.views.find(
        (item) => item.view === view,
      )?.companies;
      const title = role === 'ADMIN' ? 'OVERALL' : labels[view];
      if (!companies) return `${title}\nCounts unavailable.`;
      if (!companies.length) return `${title}\n${errors.NO_COMPANIES}`;
      const total = companies.every(countsValid)
        ? companies.reduce(
            (sum, row) => ({
              total: sum.total + row.total,
              pending: sum.pending + row.pending,
              inProgress: sum.inProgress + row.inProgress,
              completed: sum.completed + row.completed,
            }),
            { total: 0, pending: 0, inProgress: 0, completed: 0 },
          )
        : undefined;
      const empty =
        total?.total === 0
          ? '\n' +
            (view === 'ASSIGNED_TASKS'
              ? errors.NO_ASSIGNED_TASKS
              : errors.NO_TASKS)
          : '';
      return `${title}\n${total ? countsText(total) : 'Counts unavailable.'}${empty}\n\nCOMPANIES\n${companies.map((row) => `${value(row.companyName)}\n${countsText(row)}`).join('\n')}`;
    });
    const next =
      role === 'ADMIN'
        ? 'Company selection is the next dashboard action.'
        : 'Select a section in the dashboard navigation flow.';
    return dashboardTextParts([heading, ...sections, next].join('\n\n'));
  }

  company(company: CompanySummary, context: DashboardMessageContext) {
    return dashboardTextParts(
      [
        this.heading(context),
        `COMPANY: ${value(company.companyName)}`,
        countsText(company),
        'Subcategory selection is the next dashboard action.',
      ].join('\n\n'),
    );
  }

  statusSummary(
    view: DashboardView,
    companies: CompanySummary[],
    context: DashboardMessageContext,
  ) {
    return dashboardTextParts(
      [
        this.heading({ ...context, status: 'ALL' }),
        labels[view],
        companies.length
          ? companies
              .map(
                (company) =>
                  `${value(company.companyName)}\n${countsText(company)}`,
              )
              .join('\n\n')
          : errors.NO_COMPANIES,
        'Choose a status.',
      ].join('\n\n'),
    );
  }

  subcategories(
    companyName: string,
    rows: DashboardHierarchyRow[],
    context: DashboardMessageContext,
  ) {
    return this.hierarchy(
      'SUBCATEGORIES',
      `Company: ${value(companyName)}`,
      rows,
      'NO_SUBCATEGORIES',
      context,
    );
  }

  departments(
    companyName: string,
    subcategoryName: string,
    rows: DashboardHierarchyRow[],
    context: DashboardMessageContext,
  ) {
    return this.hierarchy(
      'DEPARTMENTS',
      `Company: ${value(companyName)}\nSubcategory: ${value(subcategoryName)}`,
      rows,
      'NO_DEPARTMENTS',
      context,
    );
  }

  taskList(
    page: DatabasePage<DashboardTask>,
    context: DashboardMessageContext & {
      role: Actor['role'];
      view: DashboardView;
      departmentName?: string;
    },
  ) {
    if (page.items.length > 5 || page.perPage !== 5)
      return [
        'Task list unavailable. Request a dashboard page of up to five tasks.',
      ];
    const rows = page.items.map((task, i) => {
      const assigned =
        context.role === 'ADMIN' || context.role === 'SUPERVISOR'
          ? `\nAssigned To: ${this.assignedTo(task)}`
          : '';
      return `${i + 1}. ${reference(task)} | ${value(task.title)}\n${statusLabels[task.status] ?? 'Unavailable'}${assigned}\nDue: ${dueDate(task.dueDate)}`;
    });
    return dashboardTextParts(
      [
        this.heading(context),
        labels[context.view],
        context.departmentName ? `Department: ${context.departmentName}` : '',
        `Page ${page.page} of ${Math.max(1, Math.ceil(page.total / 5))} | Total: ${page.total}`,
        rows.length ? rows.join('\n\n') : errors.NO_TASKS,
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
  }

  taskDetail(task: DashboardTask | null | undefined) {
    if (!task) return this.error('DETAIL_UNAVAILABLE');
    const assignments = task.assignments ?? [];
    const actors = [
      ...new Set(assignments.map((a) => value(a.assignedByName))),
    ];
    const assignedBy =
      actors.length === 1
        ? actors[0]
        : assignments.length
          ? assignments
              .map(
                (a) => `${value(a.employeeName)}: ${value(a.assignedByName)}`,
              )
              .join('; ')
          : 'Unavailable';
    return dashboardTextParts(
      [
        `TASK DETAILS | ${reference(task)}`,
        `Task: ${value(task.title)}`,
        `Company: ${value(task.companyName)}`,
        `Subcategory: ${value(task.subcategoryName, task.subcategoryId === null ? 'Not categorized' : 'Unavailable')}`,
        `Department: ${value(task.departmentName, task.departmentId === null ? 'Not assigned to a department' : 'Unavailable')}`,
        `Assigned To: ${this.assignedTo(task)}`,
        `Assigned By: ${assignedBy}`,
        `Due: ${dueDate(task.dueDate)}`,
        `Status: ${statusLabels[task.status] ?? 'Unavailable'}`,
        `Description:\n${value(task.description, 'No description provided.')}`,
      ].join('\n\n'),
    );
  }

  error(reason: DashboardMessageError): string[] {
    return [errors[reason]];
  }

  private heading(context: DashboardMessageContext) {
    const status =
      context.status === 'PENDING'
        ? 'Pending + In progress'
        : context.status === 'COMPLETED'
          ? 'Completed'
          : 'All tasks';
    return `TMS TASK DASHBOARD\nCreated: ${selectedDate(context.date)} (Asia/Kolkata)\nFilter: ${status}`;
  }

  private assignedTo(task: DashboardTask) {
    return (
      [
        ...new Set((task.assignments ?? []).map((a) => value(a.employeeName))),
      ].join(', ') || 'Unavailable'
    );
  }

  private hierarchy(
    title: string,
    parent: string,
    rows: DashboardHierarchyRow[],
    empty: DashboardMessageError,
    context: DashboardMessageContext,
  ) {
    return dashboardTextParts(
      [
        this.heading(context),
        parent,
        title,
        rows.length
          ? rows
              .map((row) => `${value(row.name)}\n${countsText(row)}`)
              .join('\n\n')
          : errors[empty],
      ].join('\n\n'),
    );
  }
}
