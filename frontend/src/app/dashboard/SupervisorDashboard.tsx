'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { WorkspaceIcon } from '../../components/WorkspaceIcon';
import { WorkspaceLoading } from '../../components/WorkspaceLoading';
import { CompanyDataUnavailable, useCompanies } from '../companies/company-workspace';
import type { Company } from '../companies/company-types';
import { taskShopLabel, useOrganization, type Organization } from '../companies/organization-api';
import { api } from '../lib/api';
import { formatDateInIndia, formatTimeInIndia, INDIA_TIME_ZONE } from '../lib/date';
import { useLatestRequest } from '../lib/useLatestRequest';
import { taskStatusLabels } from '../tasks/task-presentation';
import { TaskAssigneeNames } from '../tasks/TaskAssigneeNames';
import { TaskForwardedBadge } from '../tasks/TaskForwardedBadge';
import { summarizeCompany, type CompanyOverview } from './company-overview';
import { splitSupervisorTasks } from './supervisor-overview';
import { dashboardTaskStatuses, TaskStatusBar } from './TaskStatusBar';
import { OrganizationOverview } from './OrganizationOverview';
import type { Task } from './types';
import styles from './admin-dashboard.module.css';

const day = new Intl.DateTimeFormat('en-IN', { timeZone: INDIA_TIME_ZONE });
const number = new Intl.NumberFormat('en-IN');
const previewSize = 4;

export function SupervisorDashboard({ supervisorId }: { supervisorId: string }) {
  const { selectedCompany } = useCompanies();

  return (
    <div className="workspace-content space-y-5 sm:space-y-6">
      {selectedCompany ? (
        <>
          <SupervisorWorkload key={selectedCompany.id} company={selectedCompany} supervisorId={supervisorId} />
          <OrganizationOverview companyId={selectedCompany.id} />
        </>
      ) : <CompanyDataUnavailable />}
    </div>
  );
}

function SupervisorWorkload({ company, supervisorId }: { company: Company; supervisorId: string }) {
  const organization = useOrganization(company.id, true).result?.value;
  const requests = useLatestRequest();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ tasks: Task[]; now: number } | { error: string }>();
  const assignAction = (
    <Link href="/tasks/new" className="workspace-primary workspace-compact-action" title="Assign task">
      <WorkspaceIcon name="list-todo" className="size-4" />
      <span className="sr-only lg:not-sr-only">Assign task</span>
    </Link>
  );

  useEffect(() => {
    const request = requests.begin();
    void api<Task[]>('/tasks', {
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
    }).then(
      (tasks) => {
        if (request.isCurrent()) setResult({ tasks, now: Date.now() });
      },
      (error: unknown) => {
        if (request.isCurrent()) {
          setResult({ error: error instanceof Error ? error.message : 'Unable to load tasks.' });
        }
      },
    );
    return request.cancel;
  }, [attempt, requests]);

  if (!result) {
    return (
      <div className="workspace-panel flex flex-wrap items-center justify-between gap-2 pr-4">
        <WorkspaceLoading message="Loading tasks…" />
        {assignAction}
      </div>
    );
  }
  if ('error' in result) {
    return (
      <div className="workspace-panel flex flex-wrap items-center justify-between gap-3 p-4 sm:px-5">
        <p role="alert" className="text-sm text-[var(--danger)]">{result.error}</p>
        <button type="button" className="overview-outline-action" onClick={() => { setResult(undefined); setAttempt((value) => value + 1); }}>
          Try again
        </button>
        {assignAction}
      </div>
    );
  }

  const { own, team } = splitSupervisorTasks(result.tasks, supervisorId);
  const dayKey = (timestamp: number) => day.format(timestamp);

  return (
    <>
      <div className={styles.supervisorGrid}>
        <WorkloadCard
          mine
          title="My assignments"
          summary={summarizeCompany(company, own, result.now, dayKey)}
          action={<time className={styles.scope}><WorkspaceIcon name="calendar-days" className="size-4" />{formatDateInIndia(new Date())}</time>}
        />
        <WorkloadCard
          title="Team workload"
          summary={summarizeCompany(company, team, result.now, dayKey)}
          action={assignAction}
        />
      </div>
      <div className={styles.supervisorGrid}>
        <TaskPreview mine tasks={own} now={result.now} supervisorId={supervisorId} organization={organization} />
        <TaskPreview tasks={team} now={result.now} supervisorId={supervisorId} organization={organization} />
      </div>
    </>
  );
}

function WorkloadCard({ mine, title, summary, action }: { mine?: boolean; title: string; summary: CompanyOverview; action: ReactNode }) {
  return (
    <section className={mine ? styles.hero : `workspace-panel ${styles.teamHero}`} aria-label={title}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={styles.scope}>
          <WorkspaceIcon name={mine ? 'user-round' : 'users-round'} className="size-4" />
          <span className="text-sm font-semibold">{title}</span>
        </h2>
        {action}
      </header>
      <div className="mt-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <p className={styles.total}>{number.format(summary.total)} <span className="text-sm font-medium tracking-normal">{summary.total === 1 ? 'task' : 'tasks'}</span></p>
        {summary.total ? (
          <p className="text-sm font-semibold">{Math.floor(summary.counts.COMPLETED / summary.total * 100)}% completed</p>
        ) : null}
      </div>
      <div className="mt-4"><TaskStatusBar {...summary} /></div>
      <dl className={styles.legend}>
        {dashboardTaskStatuses.map((status) => (
          <div key={status}>
            <dt><span data-status={status} />{taskStatusLabels[status]}</dt>
            <dd>{number.format(summary.counts[status])}</dd>
          </div>
        ))}
      </dl>
      <dl className={styles.deadlineSummary}>
        <div><dt>Overdue</dt><dd>{number.format(summary.overdue)}</dd></div>
        <div><dt>Due later today</dt><dd>{number.format(summary.dueToday)}</dd></div>
      </dl>
    </section>
  );
}

function dueTime(task: Task) {
  const time = task.dueDate ? Date.parse(task.dueDate) : NaN;
  return Number.isFinite(time) ? time : Infinity;
}

function TaskPreview({ tasks, mine, now, supervisorId, organization }: {
  tasks: Task[];
  mine?: boolean;
  now: number;
  supervisorId: string;
  organization?: Organization;
}) {
  const queue = [...tasks]
    .sort((left, right) =>
      Number(left.status === 'COMPLETED') - Number(right.status === 'COMPLETED') ||
      dueTime(left) - dueTime(right),
    )
    .slice(0, previewSize);
  const heading = mine ? 'My priority tasks' : 'Team priority tasks';

  return (
    <section className="workspace-panel overflow-hidden" aria-label={heading}>
      <header className="border-b border-[var(--line)] p-4 sm:px-5">
        <h2 className="font-semibold">{heading}</h2>
        <p className="mt-1 text-sm text-[var(--muted)]">
          {mine ? 'Work assigned to you, including shared assignments.' : 'Work assigned to employees you supervise.'}
        </p>
      </header>
      {queue.length ? (
        <ul className="divide-y divide-[var(--line)]">
          {queue.map((task) => {
            const visibleTeammates = task.assignedEmployees.filter(({ id }) => id !== supervisorId);
            const names = visibleTeammates.slice(0, 2).map(({ name }) => name).join(', ');
            const extra = visibleTeammates.length - 2;
            const temporary = task.temporaryEmployees ?? [];
            const due = dueTime(task);
            const overdue = due < now && task.status !== 'COMPLETED';
            const today = Number.isFinite(due) && day.format(due) === day.format(now);
            const shop = taskShopLabel(organization, task.shopId);

            return (
              <li key={task.id}>
                <Link href={'/tasks?taskId=' + encodeURIComponent(task.id)} className={styles.supervisorTask}>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold [overflow-wrap:anywhere]">{task.title}</span>
                    <TaskForwardedBadge visible={task.forwardedByMe} />
                    <span className="mt-0.5 block text-xs text-[var(--muted)] [overflow-wrap:anywhere]">Reference ID: {task.referenceId}</span>
                    {shop ? <span className="mt-0.5 block text-xs text-[var(--muted)] [overflow-wrap:anywhere]">Shop: {shop}</span> : null}
                    {task.departmentName ? <span className="mt-0.5 block text-xs text-[var(--muted)] [overflow-wrap:anywhere]">Department: {task.departmentName}</span> : null}
                    {task.assignedByName ? <span className="mt-0.5 block text-xs text-[var(--muted)] [overflow-wrap:anywhere]">Original assigner: {task.assignedByName}</span> : null}
                    {names ? (
                      <span className="mt-0.5 block text-xs text-[var(--muted)] [overflow-wrap:anywhere]">
                        {mine ? 'Shared with ' : 'Assigned to '}{names}{extra > 0 ? ` +${extra} more` : ''}
                      </span>
                    ) : null}
                    {temporary.length ? (
                      <span className="mt-0.5 block text-xs text-[var(--muted)] [overflow-wrap:anywhere]">
                        <TaskAssigneeNames employees={[]} temporaryEmployees={temporary.slice(0, 2)} />
                        {temporary.length > 2 ? ` +${temporary.length - 2} more` : ''}
                      </span>
                    ) : null}
                  </span>
                  <span className={styles.taskMeta}>
                    <span className={styles.taskStatus} data-status={task.status}>{taskStatusLabels[task.status]}</span>
                    {Number.isFinite(due) ? (
                      <span className={overdue ? 'text-[var(--danger)]' : 'text-[var(--muted)]'}>
                        {overdue ? `Overdue · ${formatDateInIndia(due, { year: undefined })}` : today ? `Today · ${formatTimeInIndia(due)}` : `Due ${formatDateInIndia(due, { year: undefined })}`}
                      </span>
                    ) : <span className="text-[var(--muted)]">No deadline</span>}
                  </span>
                  <WorkspaceIcon name="arrow-up-right" className="size-4 shrink-0 text-[var(--muted)]" />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="flex items-center gap-3 p-4 text-sm text-[var(--muted)] sm:p-5">
          <WorkspaceIcon name="inbox" className="size-5 shrink-0 text-[var(--workspace-primary)]" />
          {mine ? 'No tasks are assigned to you yet.' : 'No employee tasks in your scope yet.'}
        </p>
      )}
      {tasks.length > previewSize ? (
        <p className="border-t border-[var(--line)] px-4 py-3 text-xs text-[var(--muted)] sm:px-5">
          Showing {queue.length} of {number.format(tasks.length)} tasks
        </p>
      ) : null}
      {!mine ? (
        <footer className="flex justify-end border-t border-[var(--line)] px-4 py-2 sm:px-5">
          <Link className="overview-text-action workspace-compact-action" href="/tasks" title="View all accessible tasks">
            <WorkspaceIcon name="arrow-up-right" className="size-4" />
            <span className="sr-only lg:not-sr-only">View all accessible tasks</span>
          </Link>
        </footer>
      ) : null}
    </section>
  );
}
