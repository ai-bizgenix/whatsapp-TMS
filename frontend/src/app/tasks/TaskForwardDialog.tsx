import { useEffect, useId, useRef, useState } from 'react';
import type { Employee, Task } from '../dashboard/types';
import { api, ApiError } from '../lib/api';
import { useLatestRequest } from '../lib/useLatestRequest';
import { TemporaryEmployeeBadge } from './TaskAssigneeNames';

type RegularCandidate = { employeeId: string; name: string };
type TemporaryCandidate = { temporaryEmployeeId: string; name: string };
type Candidate = RegularCandidate | TemporaryCandidate;
type Candidates<Person extends Candidate = Candidate> = { items: Person[]; hasMore: boolean };
type SearchResult = { key: string; candidates?: Candidates; error?: string };
type ForwardFeedback = { message: string } & (
  { kind: 'confirmation' } | { kind: 'error'; retry?: Candidate }
);

const maxNameLength = 80;
const candidatePageSize = 20;
const employeeName = (input: string) => input.trim().replace(/^@+/, '').trim();

async function legacyDepartmentCandidates(
  path: string,
  departmentId: string,
  assignedEmployeeIds: readonly string[],
  page: number,
  options: RequestInit,
): Promise<Candidates<RegularCandidate>> {
  const query = new URLSearchParams({ departmentId });
  const roster = await api<Pick<Employee, 'id' | 'name' | 'active' | 'roles'>[]>(
    `/tasks/assignees?${query}`, options,
  );
  const assigned = new Set(assignedEmployeeIds);
  const available = roster.filter(({ id, active, roles }) => active && roles.includes('EMPLOYEE') && !assigned.has(id));
  const offset = (page - 1) * candidatePageSize;
  const people = available.slice(offset, offset + candidatePageSize);
  const terms = new Set(people.map(({ name }) => {
    const trimmed = name.trim();
    return trimmed.length <= maxNameLength ? trimmed : Array.from(trimmed).slice(0, maxNameLength / 2).join('');
  }));
  terms.delete('');
  // The department roster lacks login eligibility. Use the task API to verify each page.
  const matches = await Promise.all([...terms].map((q) =>
    api<Candidates<RegularCandidate>>(`${path}/forward-candidates?${new URLSearchParams({ q })}`, options),
  ));
  const verified = new Map(matches.flatMap(({ items }) => items.map((item) => [item.employeeId, item] as const)));
  return {
    items: people.flatMap(({ id }) => verified.get(id) ?? []),
    hasMore: available.length > offset + candidatePageSize,
  };
}

export function TaskForwardDialog({ task, onForwarded, onClose }: {
  task: Task;
  onForwarded: (updated: Task) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const activeForward = useRef<AbortController | null>(null);
  const titleId = useId();
  const searchId = useId();
  const searchRequests = useLatestRequest();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<SearchResult>();
  const [pending, setPending] = useState<Candidate>();
  const [feedback, setFeedback] = useState<ForwardFeedback>();

  const { companyId, departmentId, assignedEmployeeIds, id, title } = task;
  const path = `/tasks/${encodeURIComponent(id)}`;
  const name = employeeName(search);
  const key = JSON.stringify([companyId, departmentId, id, name, page]);
  const current = result?.key === key ? result : undefined;
  const candidates = current?.candidates;
  const searchError = current?.error ?? '';
  const forwardError = feedback?.kind === 'error' ? feedback.message : '';
  const invalidSearch = name.length > maxNameLength;
  const loading = !invalidSearch && !current;
  const canSelect = task.canForward === true && task.forwardedByMe !== true;

  useEffect(() => {
    const element = dialog.current;
    if (!element?.open) element?.showModal();
    searchInput.current?.focus({ preventScroll: true });
    return () => activeForward.current?.abort();
  }, []);

  useEffect(() => {
    if (!canSelect || invalidSearch) return;
    const request = searchRequests.begin();
    const delay = window.setTimeout(() => {
      const query = new URLSearchParams();
      if (name) query.set('q', name);
      if (page > 1) query.set('page', String(page));
      const url = `${path}/forward-candidates${query.size ? `?${query}` : ''}`;
      const options = {
        headers: { 'x-company-id': companyId },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      };
      const regular = api<Candidates<RegularCandidate>>(url, options).catch((failure: unknown) => {
        if (!name && departmentId && failure instanceof ApiError && failure.status === 400 &&
          failure.message === 'Check the required text fields and length limits.') {
          return legacyDepartmentCandidates(path, departmentId, assignedEmployeeIds, page, options);
        }
        throw failure;
      });
      const temporaryQuery = new URLSearchParams(query);
      temporaryQuery.set('assignmentType', 'TEMPORARY');
      const temporary = api<Candidates>(`${path}/forward-candidates?${temporaryQuery}`, options).then(({ items, hasMore }) => {
        // Older servers ignore the assignment type and return the regular roster.
        const eligible = items.filter((person): person is TemporaryCandidate => 'temporaryEmployeeId' in person);
        return { items: eligible, hasMore: hasMore && (eligible.length > 0 || items.length === 0), error: undefined };
      }).catch((failure: unknown) => ({
        items: [],
        hasMore: false,
        error: failure instanceof ApiError && failure.status === 400 &&
          failure.message === 'Check the required text fields and length limits.'
          ? undefined : 'Could not load Temporary Employees. Try again.',
      }));
      void Promise.all([regular, temporary]).then(([employees, temporaryEmployees]) => {
        if (request.isCurrent()) setResult({
          key,
          candidates: { items: [...employees.items, ...temporaryEmployees.items], hasMore: employees.hasMore || temporaryEmployees.hasMore },
          error: temporaryEmployees.error,
        });
      }, (failure) => {
        if (!request.isCurrent()) return;
        setResult({ key, error: failure instanceof ApiError ? failure.message : 'Could not load employees. Try again.' });
      });
    }, name ? 200 : 0);
    return () => { window.clearTimeout(delay); request.cancel(); };
  }, [assignedEmployeeIds, attempt, canSelect, companyId, departmentId, invalidSearch, key, name, page, path, searchRequests]);

  useEffect(() => {
    if (!canSelect && !pending) closeButton.current?.focus({ preventScroll: true });
  }, [canSelect, pending]);

  function refreshCandidates() {
    searchRequests.cancel();
    setResult(undefined);
    setAttempt((value) => value + 1);
  }

  function changePage(next: number) {
    searchRequests.cancel();
    setResult(undefined);
    setPage(next);
    searchInput.current?.focus({ preventScroll: true });
  }

  async function forward(candidate: Candidate) {
    if (!canSelect || activeForward.current) return;
    const request = new AbortController();
    activeForward.current = request;
    setPending(candidate);
    setFeedback(undefined);
    try {
      const { task: updated, added } = await api<{ task: Task; added: boolean }>(`${path}/forward`, {
        method: 'POST',
        headers: { 'x-company-id': companyId },
        body: JSON.stringify('temporaryEmployeeId' in candidate
          ? { temporaryEmployeeId: candidate.temporaryEmployeeId }
          : { employeeId: candidate.employeeId }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      });
      if (request.signal.aborted) return;
      setFeedback({ kind: 'confirmation', message: added
        ? `Task forwarded to ${candidate.name}.`
        : `${candidate.name} is already assigned to this task.` });
      if (updated.canForward === true && updated.forwardedByMe !== true) {
        setPage(1);
        refreshCandidates();
        searchInput.current?.focus({ preventScroll: true });
      } else {
        searchRequests.cancel();
      }
      onForwarded(updated);
    } catch (failure) {
      if (request.signal.aborted || (failure instanceof DOMException && failure.name === 'AbortError')) return;
      const refresh = failure instanceof ApiError && [403, 404, 409].includes(failure.status);
      setFeedback({
        kind: 'error',
        message: failure instanceof ApiError ? failure.message : 'Could not confirm forwarding. Try again.',
        retry: refresh ? undefined : candidate,
      });
      if (refresh) {
        setPage(1);
        refreshCandidates();
        searchInput.current?.focus({ preventScroll: true });
      }
    } finally {
      activeForward.current = null;
      if (!request.signal.aborted) setPending(undefined);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => { if (activeForward.current) event.preventDefault(); }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        if (!activeForward.current) event.currentTarget.close();
      }}
      className="workspace-panel fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100%-2rem))] overflow-y-auto overscroll-contain rounded-xl p-4 text-[var(--text)] backdrop:bg-black/30 sm:p-5"
    >
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={titleId} className="text-lg font-semibold">Forward task</h2>
          <p className="text-sm text-[var(--muted)] [overflow-wrap:anywhere]">{title}</p>
        </div>
        <button ref={closeButton} type="button" className="overview-outline-action min-h-11 shrink-0" disabled={!!pending}
          onClick={() => { if (!activeForward.current) dialog.current?.close(); }}>Close</button>
      </header>

      {canSelect ? <>
      <label htmlFor={searchId} className="text-sm font-medium">Employee name</label>
      <input
        id={searchId}
        ref={searchInput}
        type="search"
        autoComplete="off"
        aria-invalid={invalidSearch || undefined}
        maxLength={maxNameLength + 1}
        placeholder="@Employee name"
        className="workspace-field mt-1 min-h-11 w-full min-w-0 rounded-lg border border-[var(--line)] px-3 py-2.5 text-base sm:text-sm"
        value={search}
        onChange={(event) => {
          const next = event.currentTarget.value;
          if (employeeName(next) !== name) {
            searchRequests.cancel();
            setResult(undefined);
            setFeedback(undefined);
            setPage(1);
          }
          setSearch(next);
        }}
      />

      <div className="mt-3 grid gap-2">
        {!name && !!candidates?.items.length ? <p className="text-sm font-medium">Eligible employees</p> : null}
        <p role="status" className="text-sm text-[var(--muted)]">
          {invalidSearch ? 'Use up to 80 characters.'
            : loading ? (name ? 'Searching for employees…' : 'Loading eligible employees…')
            : candidates?.items.length === 0 ? (name ? 'No matching employees.' : candidates.hasMore ? 'No eligible employees on this page.' : page === 1 ? 'No eligible employees in this department.' : 'No more eligible employees.')
            : candidates ? <span className="sr-only">{candidates.items.length} employees found.</span> : null}
        </p>
        {searchError && searchError !== forwardError ? (
          <p role="alert" className="text-sm text-[var(--danger)]">{searchError}</p>
        ) : null}
        {searchError ? <button type="button" className="overview-outline-action min-h-11 justify-self-start"
          onClick={refreshCandidates}>Try search again</button> : null}
        {!!candidates?.items.length && (
          <ul aria-label={name ? 'Matching employees' : 'Eligible employees'} className="grid max-h-[min(15rem,38dvh)] gap-1 overflow-y-auto overscroll-contain px-1 py-1">
            {candidates.items.map((candidate) => (
              <li key={'temporaryEmployeeId' in candidate ? `temporary-${candidate.temporaryEmployeeId}` : candidate.employeeId} className="min-w-0">
                <button type="button" className="workspace-field min-h-11 w-full rounded-lg border border-transparent px-3 py-2 text-left text-sm font-medium text-[var(--text)] hover:border-[var(--line)] disabled:opacity-60 [overflow-wrap:anywhere]"
                  disabled={!!pending} onClick={() => void forward(candidate)}>
                  {candidate.name}
                  {'temporaryEmployeeId' in candidate ? <> <TemporaryEmployeeBadge /></> : null}
                </button>
              </li>
            ))}
          </ul>
        )}
        {name && candidates?.hasMore ? <p className="text-sm text-[var(--muted)]">Type more of the name to narrow the results.</p> : null}
        {!name && (page > 1 || candidates?.hasMore) ? (
          <nav aria-label="Employee pages" className="flex flex-wrap items-center justify-end gap-2">
            <button type="button" className="overview-outline-action min-h-11" disabled={page === 1 || loading || !!pending}
              onClick={() => changePage(page - 1)}>Previous</button>
            <button type="button" className="overview-outline-action min-h-11" disabled={!candidates?.hasMore || loading || !!pending}
              onClick={() => changePage(page + 1)}>Next</button>
          </nav>
        ) : null}
      </div>
      </> : null}

      <p role="status" className="text-sm text-[var(--muted)] not-empty:mt-3 [overflow-wrap:anywhere]">
        {pending ? `Forwarding to ${pending.name}…` : feedback?.kind === 'confirmation' ? feedback.message : ''}
      </p>
      {feedback?.kind === 'error' ? (
        <div className="mt-3 grid gap-2">
          <p role="alert" className="text-sm text-[var(--danger)]">{feedback.message}</p>
          {feedback.retry ? <button type="button" className="overview-outline-action min-h-11 justify-self-start"
            disabled={!!pending} onClick={() => { if (feedback.retry) void forward(feedback.retry); }}>Try forwarding again</button> : null}
        </div>
      ) : null}
    </dialog>
  );
}
