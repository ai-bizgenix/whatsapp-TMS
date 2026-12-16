import { useEffect, useId, useRef, useState } from 'react';
import type { TaskTemporaryEmployee } from '../dashboard/types';
import { api, ApiError } from '../lib/api';
import { useLatestRequest } from '../lib/useLatestRequest';

export type CollectorChoice = { employeeId: string | null; name: string };
type CollectorPage = { items: { employeeId: string; name: string }[]; hasMore: boolean };

export function TaskReportCollectorFields({ taskPath, companyId, workerName, assignmentId, current, busy, onBack, onSave }: {
  taskPath: string;
  companyId: string;
  workerName: string;
  assignmentId?: string;
  current?: TaskTemporaryEmployee['reporting'];
  busy: boolean;
  onBack?: () => void;
  onSave: (choice: CollectorChoice) => void;
}) {
  const id = useId();
  const heading = useRef<HTMLLegendElement>(null);
  const requests = useLatestRequest();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [choice, setChoice] = useState<CollectorChoice>();
  const [result, setResult] = useState<{ key: string; data?: CollectorPage; error?: string }>();
  const name = search.trim().replace(/^@+/, '').trim();
  const key = JSON.stringify([taskPath, companyId, assignmentId, name, page, attempt]);
  const view = result?.key === key ? result : undefined;
  const retry = () => setAttempt((value) => value + 1);
  const selectedId = choice ? choice.employeeId : current?.collectorEmployeeId;

  useEffect(() => {
    const frame = requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const request = requests.begin();
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams();
      if (name) query.set('q', name);
      if (page > 1) query.set('page', String(page));
      if (assignmentId) query.set('assignmentId', assignmentId);
      void api<CollectorPage>(taskPath + '/report-collectors' + (query.size ? '?' + query : ''), {
        headers: { 'x-company-id': companyId },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      }).then((data) => {
        if (request.isCurrent()) setResult({ key, data });
      }, (error: unknown) => {
        if (request.isCurrent()) setResult({ key, error: error instanceof ApiError && [403, 404].includes(error.status)
          ? 'These names are no longer available.' : 'Could not load names. Try again.' });
      });
    }, name ? 200 : 0);
    return () => { window.clearTimeout(timer); request.cancel(); };
  }, [assignmentId, companyId, key, name, page, requests, taskPath]);

  function option(person: CollectorChoice) {
    return (
      <label key={person.employeeId ?? 'self'} className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 rounded-lg border border-[var(--line)] px-3 py-2 text-sm has-checked:bg-[var(--workspace-accent-soft)]">
        <input type="radio" name={id} value={person.employeeId ?? 'self'} checked={selectedId === person.employeeId}
          onChange={() => setChoice(person)} className="shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{person.name}</span>
      </label>
    );
  }

  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      if (choice && !busy && choice.employeeId !== current?.collectorEmployeeId) onSave(choice);
    }}>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <legend ref={heading} tabIndex={-1} className="text-base font-semibold">Who will collect Report?</legend>
        <p className="text-sm [overflow-wrap:anywhere]">{workerName}
          {current && <span className="block text-[var(--muted)]">Currently set to {current.collectorEmployeeId === null ? 'Self' : current.collectorName}</span>}
        </p>
        <label className="block text-sm font-medium">
          Search names
          <input type="search" autoComplete="off" maxLength={80} value={search}
            className="workspace-field mt-1 min-h-11 w-full min-w-0 rounded-lg border border-[var(--line)] px-3 py-2.5 text-base sm:text-sm"
            onChange={(event) => { setSearch(event.currentTarget.value); setPage(1); setChoice(undefined); }} />
        </label>
        <div className="grid max-h-[min(15rem,38dvh)] gap-1 overflow-y-auto overscroll-contain p-px">
          {option({ employeeId: null, name: 'Self' })}
          {view?.data?.items.map(option)}
        </div>
        {!view || view.data?.items.length === 0 ? (
          <p role="status" className="text-sm text-[var(--muted)]">{!view ? 'Loading names…' : name ? 'No matching names.' : 'No employee names available.'}</p>
        ) : null}
        {view?.error ? <div className="grid justify-items-start gap-1">
          <p role="alert" className="text-sm text-[var(--danger)]">{view.error}</p>
          <button type="button" className="overview-outline-action min-h-11" onClick={retry}>Retry names</button>
        </div> : null}
        {(page > 1 || view?.data?.hasMore) && <nav aria-label="Report collector pages" className="flex flex-wrap justify-end gap-2">
          <button type="button" className="overview-outline-action min-h-11" disabled={page <= 1}
            onClick={() => { setPage(page - 1); setChoice(undefined); }}>Previous</button>
          <button type="button" className="overview-outline-action min-h-11" disabled={!view?.data?.hasMore}
            onClick={() => { setPage(page + 1); setChoice(undefined); }}>Next</button>
        </nav>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onBack && <button type="button" className="overview-outline-action min-h-11" onClick={onBack}>Back</button>}
          <button type="submit" className="workspace-primary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-60"
            disabled={!choice || choice.employeeId === current?.collectorEmployeeId}>{assignmentId ? 'Save' : 'Forward'}</button>
        </div>
      </fieldset>
    </form>
  );
}
