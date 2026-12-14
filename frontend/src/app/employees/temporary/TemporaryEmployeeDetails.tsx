'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { PaginationBar } from '../../../components/PaginationBar';
import { WorkspaceLoading } from '../../../components/WorkspaceLoading';
import type { PaginatedResponse } from '../../dashboard/types';
import { api } from '../../lib/api';
import { formatDateInIndia, formatDateTimeInIndia } from '../../lib/date';
import { useLatestRequest } from '../../lib/useLatestRequest';
import { taskStatusLabels } from '../../tasks/task-presentation';
import {
  directoryTaskPath,
  displayedTemporaryAssignment,
  type DirectoryEmployee,
  type DirectoryTask,
  type TemporaryEmployeeSummary,
  type TemporaryEmployeeTasks,
  type TemporaryProgress,
} from '../temporary-directory';

const taskPageSize = 10;
const progressPageSize = 10;

function ProgressNote({ progress }: { progress: TemporaryProgress }) {
  const previous = progress.previousStatus ? taskStatusLabels[progress.previousStatus] : null;
  const next = progress.newStatus ? taskStatusLabels[progress.newStatus] : null;
  return (
    <div className="min-w-0 space-y-1 text-sm [overflow-wrap:anywhere]">
      <p className="text-[var(--muted)]">{formatDateTimeInIndia(progress.recordedAt)}{progress.actorName ? ` · ${progress.actorName}` : ''}</p>
      {next ? <p className="font-medium">{progress.action === 'INCOMPLETE' ? 'Marked incomplete · ' : ''}{previous && previous !== next ? `${previous} → ${next}` : next}</p> : null}
      {progress.note ? <p className="whitespace-pre-wrap">{progress.note}</p> : null}
      {progress.incompleteReason ? <p className="whitespace-pre-wrap text-[var(--muted)]">{progress.incompleteReason}</p> : null}
    </div>
  );
}

function TaskProgressHistory({ employee, task }: { employee: DirectoryEmployee; task: DirectoryTask }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: PaginatedResponse<TemporaryProgress>; error?: string }>();
  const requests = useLatestRequest();
  const key = `${page}:${attempt}`;
  const current = result?.key === key ? result : undefined;

  useEffect(() => {
    if (!open) return;
    const request = requests.begin();
    const query = new URLSearchParams({ page: String(page), perPage: String(progressPageSize) });
    void api<PaginatedResponse<TemporaryProgress>>(directoryTaskPath(employee.id, task.id) + '?' + query, {
      headers: { 'x-company-id': employee.companyId }, signal: request.signal,
    }).then((data) => {
      if (request.isCurrent()) setResult({ key, data });
    }, (error: unknown) => {
      if (request.isCurrent()) setResult({ key, error: error instanceof Error ? error.message : 'Unable to load progress history.' });
    });
    return request.cancel;
  }, [employee.companyId, employee.id, key, open, page, requests, task.id]);

  return (
    <details className="rounded-lg border border-[var(--line)]" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer px-3 py-2.5 text-sm font-semibold">Progress history</summary>
      {open ? <div className="space-y-3 border-t border-[var(--line)] p-3" aria-busy={!current}>
        {!current ? <p role="status" className="text-sm text-[var(--muted)]">Loading progress history…</p> : null}
        {current?.error ? <div className="space-y-2">
          <p role="alert" className="text-sm text-[var(--danger)]">{current.error}</p>
          <button type="button" className="overview-outline-action min-h-11" onClick={() => setAttempt((value) => value + 1)}>Retry progress history</button>
        </div> : null}
        {current?.data?.items.length ? <ul className="divide-y divide-[var(--line)]">
          {current.data.items.map((progress) => <li key={progress.id} className="py-2 first:pt-0 last:pb-0"><ProgressNote progress={progress} /></li>)}
        </ul> : current?.data ? <p className="text-sm text-[var(--muted)]">No progress updates recorded.</p> : null}
        {current?.data && current.data.total > progressPageSize ? <PaginationBar itemLabel="Progress updates"
          page={current.data.page} perPage={progressPageSize} total={current.data.total}
          totalPages={Math.ceil(current.data.total / progressPageSize)} onPageChange={setPage} /> : null}
      </div> : null}
    </details>
  );
}

function TemporaryTaskCard({ task, employee, admin }: { task: DirectoryTask; employee: DirectoryEmployee; admin: boolean }) {
  const assignments = task.temporaryEmployeeAssignments;
  const assignment = displayedTemporaryAssignment(assignments);
  if (!assignment) return null;
  const historical = Boolean(assignment.unassignedAt);
  const latestProgress = assignments.reduce<TemporaryProgress | null>((latest, row) =>
    row.latestProgress && (!latest || Date.parse(row.latestProgress.recordedAt) > Date.parse(latest.recordedAt))
      ? row.latestProgress : latest, null);
  return (
    <li className="workspace-panel min-w-0 space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h3 className="font-semibold">{task.title}</h3>
          <p className="text-sm text-[var(--muted)]">{task.referenceId}{task.departmentName ? ` · ${task.departmentName}` : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="rounded-full bg-[var(--workspace-accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--workspace-primary)]">
            {taskStatusLabels[assignment.status]}
          </span>
          <span className="rounded-full border border-[var(--line)] px-2.5 py-1 text-xs font-semibold">
            {historical ? 'Historical assignment' : 'Active assignment'}
          </span>
        </div>
      </div>
      {task.description ? <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{task.description}</p> : null}
      <dl className="grid min-w-0 grid-cols-2 gap-2 text-sm [overflow-wrap:anywhere] sm:grid-cols-3">
        <div><dt className="font-medium">Due date</dt><dd className="text-[var(--muted)]">{task.dueDate ? formatDateInIndia(task.dueDate) : 'No due date'}</dd></div>
        <div><dt className="font-medium">Assigned Supervisor</dt><dd className="text-[var(--muted)]">{assignment.assignedSupervisorName ?? 'No Supervisor assigned'}</dd></div>
        <div><dt className="font-medium">Assigned by</dt><dd className="text-[var(--muted)]">{assignment.assignedByName ?? '—'}</dd></div>
      </dl>
      <div className="rounded-lg bg-[var(--workspace-field-bg)] p-3">
        <p className="mb-1 text-sm font-semibold">Last progress update</p>
        {latestProgress ? <ProgressNote progress={latestProgress} /> : <p className="text-sm text-[var(--muted)]">No progress updates recorded.</p>}
      </div>
      <TaskProgressHistory employee={employee} task={task} />
      <details className="rounded-lg border border-[var(--line)]">
        <summary className="min-h-11 cursor-pointer px-3 py-2.5 text-sm font-semibold">Assignment history</summary>
        <ul className="divide-y divide-[var(--line)] border-t border-[var(--line)] px-3 text-sm">
          {assignments.map((row) => <li key={row.id} className="space-y-1 py-2 [overflow-wrap:anywhere]">
            <p className="font-medium">{row.assignedByName ?? 'Assigned'} · {formatDateTimeInIndia(row.assignedAt)}</p>
            <p className="text-[var(--muted)]">{row.unassignedAt ? `Ended ${formatDateTimeInIndia(row.unassignedAt)}` : 'Active assignment'}</p>
          </li>)}
        </ul>
      </details>
      {admin || !historical ? <Link href={'/tasks/' + encodeURIComponent(task.id) + '/edit?' + new URLSearchParams({ company: task.companyId })}
        className="overview-outline-action min-h-11">Open task</Link> : null}
    </li>
  );
}

function TaskSummary({ summary }: { summary: TemporaryEmployeeSummary }) {
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6" aria-label="Task summary">
      {[
        ['Total tasks', summary.totalTasks],
        ['Completed', summary.completedTasks],
        ['In progress', summary.inProgressTasks],
        ['Unfinished active tasks', summary.remainingTasks],
        ['Active assignments', summary.activeTasks],
        ['Historical assignments', summary.historicalTasks],
      ].map(([label, count]) => (
        <div key={label} className="min-w-0 rounded-lg border border-[var(--line)] bg-[var(--workspace-field-bg)] p-2.5 sm:p-3">
          <dt className="text-xs text-[var(--muted)] sm:text-sm">{label}</dt>
          <dd className="mt-0.5 text-lg font-semibold tabular-nums">{count}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TemporaryEmployeeDetails({ employee, admin, onBack }: {
  employee: DirectoryEmployee;
  admin: boolean;
  onBack: () => void;
}) {
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: TemporaryEmployeeTasks; error?: string }>();
  const requests = useLatestRequest();
  const heading = useRef<HTMLHeadingElement>(null);
  const key = `${page}:${attempt}`;
  const current = result?.key === key ? result : undefined;

  useEffect(() => { heading.current?.focus(); }, []);

  useEffect(() => {
    const request = requests.begin();
    const query = new URLSearchParams({ page: String(page), perPage: String(taskPageSize) });
    void api<TemporaryEmployeeTasks>(directoryTaskPath(employee.id) + '?' + query, {
      headers: { 'x-company-id': employee.companyId }, signal: request.signal,
    }).then((data) => {
      if (request.isCurrent()) setResult({ key, data });
    }, (error: unknown) => {
      if (request.isCurrent()) setResult({ key, error: error instanceof Error ? error.message : 'Unable to load employee tasks.' });
    });
    return request.cancel;
  }, [employee.companyId, employee.id, key, page, requests]);

  return (
    <section className="min-w-0 space-y-3" aria-labelledby="temporary-task-heading" aria-busy={!current}>
      <div className="workspace-panel min-w-0 space-y-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <h1 id="temporary-task-heading" ref={heading} tabIndex={-1} className="text-lg font-semibold">{employee.name}</h1>
            <p className="text-sm text-[var(--muted)]">{employee.isActive ? 'Active' : 'Archived'} · Temporary employee</p>
            <p className="text-sm text-[var(--muted)]">{[employee.companyName, employee.departmentName].filter(Boolean).join(' · ')}</p>
          </div>
          <button type="button" className="overview-outline-action min-h-11" onClick={onBack}>Back to directory</button>
        </div>
        {current?.data?.summary ? <TaskSummary summary={current.data.summary} /> : null}
      </div>
      {!current ? <WorkspaceLoading message="Loading employee tasks…" /> : null}
      {current?.error ? <div className="workspace-panel space-y-2 p-4">
        <p role="alert" className="text-sm text-[var(--danger)]">{current.error}</p>
        <button type="button" className="overview-outline-action min-h-11" onClick={() => setAttempt((value) => value + 1)}>Retry</button>
      </div> : null}
      {current?.data?.items.length ? <ul className="grid gap-3" aria-label="Temporary assignments">
        {current.data.items.map((task) => <TemporaryTaskCard key={task.id} task={task} employee={employee} admin={admin} />)}
      </ul> : current?.data ? <p role="status" className="workspace-panel p-4 text-sm text-[var(--muted)]">No visible task assignments for this employee.</p> : null}
      {current?.data && current.data.total > taskPageSize ? <div className="workspace-panel p-3 sm:p-4">
        <PaginationBar itemLabel="Tasks" page={current.data.page} perPage={taskPageSize} total={current.data.total}
          totalPages={Math.ceil(current.data.total / taskPageSize)} onPageChange={setPage} />
      </div> : null}
    </section>
  );
}
