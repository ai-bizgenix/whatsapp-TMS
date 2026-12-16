'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { PlusIcon } from '@heroicons/react/24/outline';
import { CompanyPicker } from '../../../components/CompanyPicker';
import { DashboardSidebar, DashboardTopbar } from '../../../components/DashboardShell';
import { useCurrentUser } from '../../../components/SessionBoundary';
import { WorkspaceLoading } from '../../../components/WorkspaceLoading';
import { CompanyDataUnavailable, useCompanies } from '../../companies/company-workspace';
import { api } from '../../lib/api';
import { formatDateInIndia } from '../../lib/date';
import { isAdminRole } from '../../lib/roles.mjs';
import { getWorkspaceNavItems, routeSection } from '../../lib/workspace';
import { useLatestRequest } from '../../lib/useLatestRequest';
import { TaskEditor } from '../TaskEditor';
import { repeatTaskStatus, repeatTiming, type RepeatTaskSchedule } from '../task-repeat';

const path = '/task-recurrences';
const listHref = '/tasks/repeat';

function schedulePath(id: string) {
  return `${path}/${encodeURIComponent(id)}`;
}

type Schedules = { items: RepeatTaskSchedule[] } | { item: RepeatTaskSchedule } | { error: string };

export function RepeatTasksWorkspace({ scheduleId }: { scheduleId?: string }) {
  const { selectedCompany } = useCompanies();
  return <ScopedRepeatTasksWorkspace key={JSON.stringify([selectedCompany?.id, scheduleId])}
    companyId={selectedCompany?.id} scheduleId={scheduleId} />;
}

function ScopedRepeatTasksWorkspace({ companyId, scheduleId }: { companyId?: string; scheduleId?: string }) {
  const router = useRouter();
  const viewer = useCurrentUser();
  const admin = isAdminRole(viewer?.roles);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [schedules, setSchedules] = useState<Schedules>();
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<string>();
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const requests = useLatestRequest();

  useEffect(() => {
    if (!companyId) return;
    const request = requests.begin();
    const options = {
      headers: { 'x-company-id': companyId },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
    };
    const load = scheduleId
      ? api<RepeatTaskSchedule>(schedulePath(scheduleId), options).then((item) => ({ item }))
      : api<RepeatTaskSchedule[]>(path, options).then((items) => ({ items }));

    void load.then((result) => {
      if (request.isCurrent()) setSchedules(result);
    }, (failure: unknown) => {
      if (request.isCurrent()) setSchedules({ error: failure instanceof Error ? failure.message : 'Could not load repeat tasks.' });
    });
    return request.cancel;
  }, [attempt, companyId, requests, scheduleId]);

  async function toggle(schedule: RepeatTaskSchedule) {
    if (pending || !companyId) return;
    const request = requests.begin();
    setPending(schedule.id);
    setActionError('');
    setNotice('');
    try {
      const result = await api<RepeatTaskSchedule>(`${schedulePath(schedule.id)}/${schedule.isActive ? 'pause' : 'resume'}`, {
        method: 'POST',
        headers: { 'x-company-id': companyId },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      });
      if (!request.isCurrent()) return;
      setSchedules((current) => current && 'items' in current
        ? { items: current.items.map((row) => row.id === result.id ? result : row) } : current);
      setNotice(`${result.title} ${result.isActive ? 'resumed' : 'paused'}.`);
    } catch (failure) {
      if (request.isCurrent()) setActionError(failure instanceof Error ? failure.message : 'Could not update the repeat task.');
    } finally {
      if (request.isCurrent()) setPending(undefined);
    }
  }

  if (schedules && 'item' in schedules) {
    return <TaskEditor mode="create" repeatSchedule={schedules.item} returnToRepeatTasks />;
  }

  const items = schedules && 'items' in schedules ? schedules.items : undefined;
  const running = items?.filter((schedule) => repeatTaskStatus(schedule) === 'Running').length ?? 0;
  const paused = items?.filter((schedule) => repeatTaskStatus(schedule) === 'Paused').length ?? 0;

  return (
    <main className="workspace-shell min-h-dvh lg:flex">
      <DashboardSidebar activeSection="repeat-tasks" navItems={getWorkspaceNavItems()} open={sidebarOpen}
        onClose={() => setSidebarOpen(false)} onSelect={(section) => {
          setSidebarOpen(false);
          routeSection(router, section);
        }} />
      <div className="min-w-0 flex-1">
        <DashboardTopbar title={scheduleId ? 'Edit repeat task' : 'Repeat Tasks'} initials={viewer?.name.charAt(0) ?? 'A'}
          navigationOpen={sidebarOpen} onMenuOpen={() => setSidebarOpen(true)} />
        <div className="workspace-content space-y-3 sm:space-y-4">
          {scheduleId ? (
            <Link href={listHref} className="overview-text-action">Back to Repeat Tasks</Link>
          ) : (
            <div className="flex items-center gap-2 sm:flex-wrap sm:justify-between sm:gap-3">
              {admin ? (
                <div className="min-w-0 max-sm:w-44 max-sm:[&>div]:w-full max-sm:[&_svg]:left-2 max-sm:[&_:is(select,p)]:pl-7">
                  <CompanyPicker compact disabled={Boolean(pending)} />
                </div>
              ) : null}
              {companyId ? <Link href="/tasks/new?repeat=1&back=repeat" aria-label="Create Repeat Task"
                className={`workspace-primary workspace-compact-action ${admin ? 'sm:ml-auto' : 'ml-auto'}`}>
                <PlusIcon aria-hidden="true" className="size-5 sm:size-4" />
                <span className="sr-only sm:not-sr-only">Create Repeat Task</span>
              </Link> : null}
            </div>
          )}
          {!companyId ? <CompanyDataUnavailable /> : !schedules ? <WorkspaceLoading message="Loading repeat tasks…" />
            : 'error' in schedules ? (
              <div className="workspace-panel flex flex-wrap items-center justify-between gap-3 p-4">
                <p role="alert" className="text-sm text-[var(--danger)]">{schedules.error}</p>
                <button type="button" className="overview-outline-action" onClick={() => {
                  setSchedules(undefined);
                  setAttempt((value) => value + 1);
                }}>Try again</button>
              </div>
            ) : null}
          {items ? (
            <>
              <dl className="grid grid-cols-3 gap-2 sm:gap-4">
                {[['Total', items.length], ['Running', running], ['Paused', paused]].map(([label, count]) => (
                  <div key={label} className="workspace-panel min-w-0 px-3 py-2 sm:px-4 sm:py-3">
                    <dt className="text-sm text-[var(--muted)]">{label}</dt>
                    <dd className="text-xl font-semibold">{count}</dd>
                  </div>
                ))}
              </dl>
              {actionError ? <p role="alert" className="text-sm text-[var(--danger)]">{actionError}</p> : null}
              {notice ? <p role="status" className="text-sm">{notice}</p> : null}
              {!items.length ? <p className="workspace-panel p-4 text-sm text-[var(--muted)]">No repeat tasks in this workspace.</p> : (
                <ul aria-label="Repeat task schedules" className="space-y-2">
                  {items.map((schedule) => (
                    <li key={schedule.id} className="workspace-panel flex flex-wrap items-start gap-2 p-3 sm:gap-4 sm:p-4">
                      <div className="flex min-w-0 flex-[1_1_12rem] items-baseline gap-2 sm:block sm:space-y-1">
                        <h2 className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">{schedule.title}</h2>
                        <p className="shrink-0 text-sm text-[var(--muted)]">{repeatTaskStatus(schedule)}</p>
                      </div>
                      <dl className="grid min-w-0 flex-[3_1_25rem] grid-cols-3 gap-2 text-xs sm:gap-3 sm:text-sm">
                        <div className="min-w-0">
                          <dt className="font-medium">Assignees</dt>
                          <dd className="text-[var(--muted)] [overflow-wrap:anywhere]">{schedule.assignees.map(({ name }) => name).join(', ') || 'None listed'}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="font-medium">Repeat timing</dt>
                          <dd className="text-[var(--muted)]">{repeatTiming(schedule.repeat)}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="font-medium">Next assignment</dt>
                          <dd className="text-[var(--muted)]">{schedule.nextExecutionDate ? (
                            <>
                              <time dateTime={schedule.nextExecutionDate}>{formatDateInIndia(schedule.nextExecutionDate)}</time>
                              {!schedule.isActive ? ' (on resume)' : null}
                            </>
                          ) : '—'}</dd>
                        </div>
                      </dl>
                      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                        {schedule.nextExecutionDate ? <button type="button" className="overview-outline-action min-h-11" disabled={Boolean(pending)}
                          aria-label={`${schedule.isActive ? 'Pause' : 'Start Again'} ${schedule.title}`}
                          onClick={() => void toggle(schedule)}>
                          {pending === schedule.id ? 'Saving…' : schedule.isActive ? 'Pause' : 'Start Again'}
                        </button> : null}
                        <Link href={`${listHref}/${encodeURIComponent(schedule.id)}`} aria-label={`Edit ${schedule.title}`}
                          className="overview-text-action min-h-11">Edit</Link>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {paused ? <p className="text-sm text-[var(--muted)]">Starting a paused schedule again also assigns tasks for any missed dates.</p> : null}
            </>
          ) : null}
        </div>
      </div>
    </main>
  );
}
