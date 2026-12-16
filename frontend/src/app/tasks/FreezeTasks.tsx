'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { PaginationBar } from '../../components/PaginationBar';
import { WorkspaceLoading } from '../../components/WorkspaceLoading';
import type { Employee, PaginatedResponse, Task } from '../dashboard/types';
import { api, ApiError } from '../lib/api';
import { formatDateInIndia, indiaCalendarDate } from '../lib/date';
import { useLatestRequest } from '../lib/useLatestRequest';
import { newRepeatRequestId as newRequestId } from './task-repeat';
import { RescheduleMessage, useRescheduleNames } from './reschedule-messages';
import { collectRequests, freezeStages, matchesRequest, openStages, orderRequests, pageRequests, requestQuery,
  type FreezeAction, type FreezeFilters, type FreezeRequest, type FreezeScope, type FreezeStage } from './freeze-requests';
import styles from './FreezeTasks.module.css';

type Role = 'ADMIN' | 'SUPERVISOR' | 'EMPLOYEE';
type Props = {
  companyIds: readonly string[]; role: Role; viewerId: string; filters: FreezeFilters;
  companies?: readonly { id: string; name: string }[];
  people: readonly Employee[]; search: string; revision: number;
  requestId?: string | null; onClearRequest?: () => void; onChanged: () => void;
};
const path = '/tasks/reschedule-requests';
const button = 'overview-outline-action workspace-compact-action';
const select = 'workspace-field h-11 min-w-0 rounded-lg border px-2 text-sm';
const readPage = (signal: AbortSignal) => (company: string, query: URLSearchParams) =>
  api<PaginatedResponse<FreezeRequest>>(path + '?' + query, { signal, headers: { 'x-company-id': company } });

type QueueQuery = {
  companies: string[]; scope: FreezeScope; stage: FreezeStage | ''; filters: FreezeFilters;
  search: string; supervisorDepartments: string[]; supervisorCompany?: string; requestId?: string | null;
};

async function readFiltered(query: QueueQuery, signal: AbortSignal) {
  const rows: FreezeRequest[] = [];
  const { filters, supervisorDepartments } = query;
  for (const company of query.companies) {
    if (!query.requestId && filters.supervisor && query.supervisorCompany && query.supervisorCompany !== company) continue;
    const candidates = await collectRequests(readPage(signal), company, query.requestId ? 'all' : query.scope,
      query.requestId ? '' : query.stage, query.requestId);
    if (query.requestId) {
      if (candidates.length) return candidates;
      continue;
    }
    const filtered = candidates.filter((row) => matchesRequest(row, filters, query.search, indiaCalendarDate));
    const tasks = new Map<string, Promise<Pick<Task, 'shopId' | 'assignedEmployeeIds'> | null>>();
    async function matchesPlacement(row: FreezeRequest) {
      const supervisorInDepartment = row.routingDepartmentIds.some((id) => supervisorDepartments.includes(id));
      if (!filters.shopId && (!filters.supervisor || supervisorInDepartment)) return true;
      // The request serializer omits task shop and task roster. Read authorized task
      // detail only when those fields are necessary, including for fully frozen tasks.
      if (!tasks.has(row.taskId)) {
        tasks.set(row.taskId, api<Task>('/tasks/' + encodeURIComponent(row.taskId), {
          signal, headers: { 'x-company-id': company },
        }).catch((error: unknown) => {
          if (error instanceof ApiError && [403, 404].includes(error.status)) return null;
          throw error;
        }));
      }
      const task = await tasks.get(row.taskId);
      return !!task && (!filters.shopId || task.shopId === filters.shopId)
        && (!filters.supervisor || supervisorInDepartment || task.assignedEmployeeIds.includes(filters.supervisor));
    }
    for (let i = 0; i < filtered.length; i += 4) {
      const group = filtered.slice(i, i + 4);
      const matches = await Promise.all(group.map(matchesPlacement));
      rows.push(...group.filter((_, index) => matches[index]));
    }
  }
  return orderRequests(rows);
}

type ReadResult = { key: string; attempt: string; data?: PaginatedResponse<FreezeRequest> | FreezeRequest[]; error?: string };

function DecisionControls({ row, refreshing, onSaved, onConflict }: {
  row: FreezeRequest; refreshing: boolean; onSaved: (message: string) => void; onConflict: (message: string) => void;
}) {
  const writes = useLatestRequest();
  const locked = useRef(false);
  const intent = useRef<{ signature: string; key: string } | null>(null);
  const [decidedRevision, setDecidedRevision] = useState<number>();
  const [pending, setPending] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const textarea = useRef<HTMLTextAreaElement>(null);
  const replying = row.allowedActions.includes('REPLY');
  const rejectForm = rejecting && row.allowedActions.includes('REJECT');
  const disabled = pending || refreshing || decidedRevision === row.revision;

  async function decide(action: FreezeAction) {
    if (locked.current || disabled || !row.allowedActions.includes(action)) return;
    const note = action === 'APPROVE' ? undefined : message.trim();
    if (note === '') { setError('Enter a message.'); textarea.current?.focus(); return; }
    const signature = JSON.stringify([row.companyId, row.id, row.revision, action, note]);
    if (intent.current?.signature !== signature) intent.current = { signature, key: newRequestId() };
    const request = writes.begin();
    locked.current = true;
    setPending(true);
    setError('');
    try {
      const updated = await api<FreezeRequest>(path + '/' + encodeURIComponent(row.id) + '/decision', {
        method: 'POST', signal: request.signal, headers: { 'x-company-id': row.companyId },
        body: JSON.stringify({ action, revision: row.revision, idempotencyKey: intent.current.key, message: note }),
      });
      if (!request.isCurrent()) return;
      intent.current = null;
      setDecidedRevision(row.revision);
      setRejecting(false);
      setMessage('');
      onSaved(updated.stage === 'RETURNED_TO_EMPLOYEE'
        ? 'Message sent. The assignment has returned to Active Tasks.'
        : updated.taskTitle + ' · ' + freezeStages[updated.stage]);
    } catch (failure) {
      if (!request.isCurrent()) return;
      if (failure instanceof ApiError && failure.status === 409) {
        try {
          const [latest] = await collectRequests(readPage(request.signal), row.companyId, 'all', '', row.id);
          if (!request.isCurrent()) return;
          onConflict(latest ? failure.message + ' Current stage: ' + freezeStages[latest.stage] + '.'
            : 'This request is no longer available in this workspace.');
        } catch {
          if (request.isCurrent()) onConflict('The request changed. Reload the requests to see its current state.');
        }
      } else {
        setError(failure instanceof Error ? failure.message : 'Unable to save this decision.');
      }
    } finally {
      locked.current = false;
      if (request.isCurrent()) setPending(false);
    }
  }

  return <fieldset className="min-w-0 space-y-2" disabled={disabled} aria-label={'Decision for ' + row.taskTitle}>
    {replying || rejectForm ? <form className="space-y-1" onSubmit={(event) => { event.preventDefault(); void decide(replying ? 'REPLY' : 'REJECT'); }}>
      <label className="grid gap-1 text-sm font-semibold">
        {replying ? 'Your message to the requester' : row.stage === 'PENDING_ADMIN' ? 'Return message to Supervisor' : 'Rejection message to requester'}
        <textarea ref={textarea} className="workspace-field w-full rounded-lg border px-2 py-1 font-normal" rows={2}
          required maxLength={2000} disabled={pending} value={message} onChange={(event) => setMessage(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-1">
        <button type="submit" className={button} disabled={pending}>{pending ? 'Sending…' : replying ? 'Send reply' : 'Send rejection'}</button>
        {rejectForm ? <button type="button" disabled={pending} className={button}
          onClick={() => { setRejecting(false); setError(''); }}>Cancel</button> : null}
      </div>
    </form> : <div className="flex flex-wrap gap-1">
      {row.allowedActions.includes('APPROVE') ? <button type="button" className={styles.decision} disabled={pending}
        onClick={() => void decide('APPROVE')}>
        <span><CheckIcon aria-hidden="true" className="size-3.5" />{pending ? 'Saving…' : 'Approve'}</span>
      </button> : null}
      {row.allowedActions.includes('REJECT') ? <button type="button" className={styles.decision} data-action="reject" disabled={pending}
        onClick={() => { setRejecting(true); setError(''); requestAnimationFrame(() => textarea.current?.focus()); }}>
        <span><XMarkIcon aria-hidden="true" className="size-3.5" />Reject</span>
      </button> : null}
    </div>}
    {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
  </fieldset>;
}

export function FreezeTasks({ companyIds, companies, role, viewerId, filters, people, search, revision,
  requestId, onClearRequest, onChanged }: Props) {
  const [scope, setScope] = useState<FreezeScope>('open');
  const [stage, setStage] = useState<FreezeStage | ''>('');
  const [pagination, setPagination] = useState({ key: '', page: 1 });
  const [perPage, setPerPage] = useState(25);
  const [retry, setRetry] = useState(0);
  const [notice, setNotice] = useState<{ key: string; text: string }>();
  const [result, setResult] = useState<ReadResult>();
  const reads = useLatestRequest();

  const supervisor = filters.supervisor ? people.find((person) => person.id === filters.supervisor) : undefined;
  const queryKey = JSON.stringify({ companies: companyIds, scope, stage, filters, search,
    supervisorDepartments: supervisor?.supervisedDepartmentIds ?? [], supervisorCompany: supervisor?.companyId,
    requestId, role, viewerId });
  const page = pagination.key === queryKey ? pagination.page : 1;
  const local = companyIds.length !== 1 || !!requestId || !!search || Object.values(filters).some(Boolean);
  const requestedPage = local ? 0 : page;
  const requestedSize = local ? 100 : perPage;
  const key = JSON.stringify([queryKey, requestedPage, requestedSize]);
  const attempt = JSON.stringify([revision, retry]);
  useEffect(() => {
    const request = reads.begin();
    const query: QueueQuery = JSON.parse(queryKey);
    const timer = window.setTimeout(() => {
      const fetchRows = local ? readFiltered(query, request.signal)
        : readPage(request.signal)(query.companies[0], requestQuery(query.scope, query.stage, requestedPage, requestedSize));
      void fetchRows.then((data) => {
        if (request.isCurrent()) setResult({ key, attempt, data });
      }, (error: unknown) => {
        if (request.isCurrent()) setResult({ key, attempt, error: error instanceof Error ? error.message : 'Unable to load freeze requests.' });
      });
    }, query.search ? 250 : 0);
    return () => { window.clearTimeout(timer); request.cancel(); };
  }, [reads, queryKey, local, key, requestedPage, requestedSize, attempt]);

  const current = result?.key === key ? result : undefined;
  const data = Array.isArray(current?.data) ? pageRequests(current.data, page, perPage) : current?.data;
  const busy = current?.attempt !== attempt;
  const stages = (Object.keys(freezeStages) as FreezeStage[]).filter((item) => scope === 'all'
    || (scope === 'open') === openStages.includes(item));
  const management = role === 'ADMIN' || role === 'SUPERVISOR';
  const senderName = useRescheduleNames(data?.items, viewerId, management);

  function changed(message: string) {
    setNotice({ key: queryKey, text: message });
    onChanged();
    setRetry((n) => n + 1);
  }

  return <div className="space-y-3" aria-label="Freeze Tasks">
    {requestId ? <button type="button" className={button} onClick={onClearRequest}>Show all requests</button> :
      <div className="flex flex-wrap gap-2">
        <select aria-label="Request scope" className={select} value={scope} onChange={(event) => {
          setScope(event.target.value as FreezeScope); setStage(''); setNotice(undefined);
        }}>
          <option value="open">Open requests</option><option value="history">Request history</option><option value="all">All requests</option>
        </select>
        <select aria-label="Approval stage" className={select} value={stage} onChange={(event) => { setStage(event.target.value as FreezeStage | ''); setNotice(undefined); }}>
          <option value="">All stages</option>{stages.map((value) => <option key={value} value={value}>{freezeStages[value]}</option>)}
        </select>
      </div>}
    {notice?.key === queryKey ? <p role="status" className="workspace-panel px-3 py-2 text-sm font-semibold">{notice.text}</p> : null}
    {current?.error ? <div className="workspace-panel flex flex-wrap items-center justify-between gap-2 p-4">
      <p role="alert" className="text-sm text-[var(--danger)]">{current.error}</p>
      <button type="button" className={button} onClick={() => setRetry((n) => n + 1)}>Try again</button>
    </div> : null}
    {busy && !data ? <div className="workspace-panel"><WorkspaceLoading message="Loading freeze requests…" /></div> : null}
    {data?.items.length ? <section className="workspace-panel" aria-label="Reschedule requests" aria-busy={busy}>
      <div className={styles.header} aria-hidden="true" data-management={management}>
        <span>S.No.</span><span>Task / reason</span><span>Dates</span><span>Approval stage</span>{management && <span>Actions</span>}
      </div>
      <ol>{data.items.map((row, index) => <li key={row.id} className={styles.row} data-management={management}>
        <span className={styles.serial}>{(data.page - 1) * data.perPage + index + 1}.</span>
        <div>
          <h3 className="font-semibold">{row.taskTitle}</h3>
          <p className="text-xs text-[var(--muted)]">{row.employeeName}{row.assignmentType === 'TEMPORARY' && ' (Temporary)'}</p>
          {companyIds.length > 1 && <p className="text-xs text-[var(--muted)]">{companies?.find(({ id }) => id === row.companyId)?.name}</p>}
          <p className="mt-1 whitespace-pre-line">{row.reason}</p>
        </div>
        <dl className={styles.dates}>
          <div><dt>Requested</dt><dd><time dateTime={row.requestedDate}>{formatDateInIndia(row.requestedDate)}</time></dd></div>
          {row.effectiveDueAt && <div><dt>Deadline</dt><dd><time dateTime={row.effectiveDueAt}>{formatDateInIndia(row.effectiveDueAt)}</time></dd></div>}
          {row.approvedDate && <div><dt>Reactivation</dt><dd><time dateTime={row.approvedDate}>{formatDateInIndia(row.approvedDate)}</time></dd></div>}
        </dl>
        <strong>{freezeStages[row.stage]}</strong>
        {((management && row.adminMessage) || row.supervisorMessage) && <div className={styles.messages}>
          {management && row.adminMessage && <RescheduleMessage name={senderName(row, 'admin')} message={row.adminMessage} />}
          {row.supervisorMessage && <RescheduleMessage name={senderName(row, 'supervisor')} message={row.supervisorMessage} />}
        </div>}
        {management && <div className={styles.actions}>
          {row.allowedActions.length ? <DecisionControls row={row} refreshing={busy} onSaved={changed} onConflict={(message) => {
            setNotice({ key: queryKey, text: message }); setRetry((n) => n + 1);
          }} /> : <span className="hidden text-[var(--muted)] md:inline">—</span>}
        </div>}
      </li>)}</ol>
    </section> : data && !busy ? <p className="workspace-panel p-6 text-center font-semibold">
      {requestId ? 'This request is unavailable in the selected company.' : 'No reschedule requests match this view.'}
    </p> : null}
    {!requestId && data && data.total > 0 ? <div className="workspace-panel p-4">
      <PaginationBar itemLabel="Requests" busy={busy} page={data.page} perPage={perPage} total={data.total}
        totalPages={Math.max(1, Math.ceil(data.total / perPage))} onPageChange={(value) => setPagination({ key: queryKey, page: value })}
        onPerPageChange={(size) => { setPerPage(size); setPagination({ key: queryKey, page: 1 }); }} />
    </div> : null}
  </div>;
}
