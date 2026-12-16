'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { PaginationBar } from '../../components/PaginationBar';
import type { ReportingAssignment } from '../dashboard/types';
import { ApiError } from '../lib/api';
import { AssistanceMessageForm } from './AssistanceMessageForm';
import { AssistanceThread } from './AssistanceThread';
import { assistanceApi, type AssistanceConversation, type AssistancePagination, type ConversationLink, type Recipient } from './assistance-api';

type TaskOptions = AssistancePagination & { recipients: Recipient[]; conversations: AssistanceConversation[] };

export function TaskAssistance({ taskId, title, report, companyId, onClose }: {
  taskId: string; title: string; report?: ReportingAssignment; companyId?: string; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const labelId = useId();
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(1);
  const [requestedPage, setRequestedPage] = useState(1);
  const [options, setOptions] = useState<TaskOptions>();
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<ConversationLink | null>();
  const path = '/tasks/' + encodeURIComponent(taskId);
  const reportingAssignmentId = report?.assignmentId;

  useEffect(() => {
    const element = dialog.current;
    if (!element?.open) element?.showModal();
  }, []);

  useEffect(() => {
    const request = new AbortController();
    const query = new URLSearchParams({ page: String(page) });
    if (reportingAssignmentId) query.set('reportingAssignmentId', reportingAssignmentId);
    void assistanceApi<TaskOptions>(path + '?' + query, companyId, { signal: request.signal }).then((result) => {
      if (request.signal.aborted) return;
      setOptions(result);
      setRequestedPage(page);
      setError('');
    }, (failure) => {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load assistance for this task.');
    });
    return () => request.abort();
  }, [attempt, companyId, page, path, reportingAssignmentId]);

  async function create(message: string, recipientId: string) {
    try {
      const conversation = await assistanceApi<ConversationLink>(path, companyId, {
        method: 'POST', body: JSON.stringify({ message, recipientId, reportingAssignmentId }),
      });
      setSelected(conversation);
      setAttempt((current) => current + 1);
    } catch (failure) {
      if (failure instanceof ApiError && [403, 409].includes(failure.status)) setAttempt((current) => current + 1);
      throw failure;
    }
  }

  const recipient = options?.recipients[0];
  const active = selected ?? (selected === undefined || !recipient ? options?.conversations[0] : undefined);
  const showPicker = options && (options.conversations.length > 1 || (recipient && options.conversations.length > 0));

  return (
    <dialog ref={dialog} aria-labelledby={labelId} onClose={onClose}
      className="workspace-panel fixed inset-0 m-auto max-h-[85dvh] w-[min(36rem,calc(100%-2rem))] overflow-y-auto rounded-xl p-4 text-[var(--text)] backdrop:bg-black/30 sm:p-5">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 id={labelId} className="text-lg font-semibold">Task assistance</h2>
          <p className="text-sm text-[var(--muted)] [overflow-wrap:anywhere]">{title}</p>
          {report ? <p className="text-sm font-semibold [overflow-wrap:anywhere]">Report for {report.temporaryEmployeeName}</p> : null}
        </div>
        <button type="button" className="overview-outline-action" onClick={() => dialog.current?.close()}>Close</button>
      </div>
      {error ? (
        <div className="grid justify-items-start gap-2">
          <p role="alert" className="text-sm text-red-700">{error}</p>
          <button type="button" className="overview-outline-action" onClick={() => { setError(''); setAttempt((n) => n + 1); }}>Try again</button>
        </div>
      ) : !options ? <p role="status" className="text-sm text-[var(--muted)]">Loading assistance…</p> : (
        <div className="grid gap-4">
          {showPicker ? (
            <div className="flex flex-wrap gap-2" aria-label="Task assistance conversations">
              {options.conversations.map((conversation) => (
                <button type="button" key={conversation.id} aria-pressed={active?.id === conversation.id}
                  className="overview-outline-action" onClick={() => setSelected(conversation)}>
                  {conversation.sent ? 'To ' + conversation.recipientName : 'From ' + conversation.requesterName}
                </button>
              ))}
              {recipient ? <button type="button" className="overview-outline-action" aria-pressed={!active}
                onClick={() => setSelected(null)}>New request</button> : null}
            </div>
          ) : null}
          {options.total > options.perPage ? <PaginationBar itemLabel="Task conversations" {...options}
            totalPages={Math.ceil(options.total / options.perPage)} busy={requestedPage !== page}
            onPageChange={(next) => {
              if (selected === undefined) setSelected(active ?? null);
              setPage(next);
            }} /> : null}
          {active ? <AssistanceThread key={active.id} {...active} showTaskDetails={false} />
            : recipient ? <AssistanceMessageForm recipient={recipient} onSubmit={(message) => create(message, recipient.id)} />
            : <p role="status" className="text-sm text-[var(--muted)]">Assistance is unavailable for this task.</p>}
        </div>
      )}
    </dialog>
  );
}
