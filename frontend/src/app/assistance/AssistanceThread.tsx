'use client';

import { useEffect, useRef, useState } from 'react';
import { PaginationBar } from '../../components/PaginationBar';
import { ApiError } from '../lib/api';
import { formatDateTimeInIndia } from '../lib/date';
import { AssistanceMessageForm } from './AssistanceMessageForm';
import { assistanceApi, assistanceNotificationsChanged, type AssistanceConversation, type AssistanceMessage, type AssistancePagination, type ConversationLink } from './assistance-api';
import { assistanceTaskDescription } from './task-description';

type Detail = AssistanceConversation & AssistancePagination & { messages: AssistanceMessage[] };

export function AssistanceThread({ companyId, id, onReply, showTaskDetails = true, compact = false }: ConversationLink & {
  onReply?: () => void;
  showTaskDetails?: boolean;
  compact?: boolean;
}) {
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  // Leaving the page unset follows the newest messages when polling or replying.
  const [page, setPage] = useState<number>();
  const [requestedPage, setRequestedPage] = useState<number>();
  const lastRead = useRef<string | undefined>(undefined);
  const path = '/' + encodeURIComponent(id);

  useEffect(() => {
    const controller = new AbortController();
    let latest = 0;
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return;
      const sequence = ++latest;
      try {
        const result = await assistanceApi<Detail>(path + '?page=' + (page ?? Number.MAX_SAFE_INTEGER), companyId, { signal: controller.signal });
        if (controller.signal.aborted || latest !== sequence) return;
        setDetail(result);
        setRequestedPage(page);
        setError('');
      } catch (failure) {
        if (controller.signal.aborted || latest !== sequence) return;
        setError(failure instanceof Error ? failure.message : 'Could not load this conversation.');
      }
    };
    void refresh();
    const interval = window.setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [attempt, companyId, page, path]);

  useEffect(() => {
    const messageId = detail?.messages.at(-1)?.id;
    if (!messageId || lastRead.current === messageId || document.visibilityState === 'hidden') return;
    const controller = new AbortController();
    void assistanceApi(path + '/read', companyId, {
      method: 'PATCH', body: JSON.stringify({ messageId }), signal: controller.signal,
    }).then(() => {
      if (controller.signal.aborted) return;
      lastRead.current = messageId;
      window.dispatchEvent(new Event(assistanceNotificationsChanged));
    }, () => { /* Retry on the next refresh. */ });
    return () => controller.abort();
  }, [companyId, detail, path]);

  async function reply(message: string) {
    try {
      await assistanceApi(path + '/messages', companyId, { method: 'POST', body: JSON.stringify({ message }) });
      setDetail((current) => current && { ...current, replied: true });
      setPage(undefined);
      setAttempt((current) => current + 1);
      onReply?.();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        setAttempt((current) => current + 1);
        onReply?.();
      }
      throw failure;
    }
  }

  return (
    <div className="grid min-w-0 gap-4">
      {error ? (
        <div className="grid justify-items-start gap-2">
          <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>
          <button type="button" className="overview-outline-action" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </div>
      ) : null}
      {!detail && !error ? <p role="status" className="text-sm text-[var(--muted)]">Loading conversation…</p> : null}
      {detail && !error ? (
        <>
          {compact ? <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{detail.taskTitle}</h2> : null}
          {showTaskDetails && !compact ? <section aria-label="Task details" className="grid gap-3 rounded-xl border border-[var(--line)] bg-[var(--workspace-field-bg)] p-3 sm:p-4">
            <div>
              <p className="text-sm font-medium text-[var(--muted)]">Task</p>
              <h2 className="mt-0.5 text-lg leading-snug font-semibold [overflow-wrap:anywhere]">{detail.taskTitle}</h2>
              <p className="mt-0.5 text-xs text-[var(--muted)] [overflow-wrap:anywhere]">Reference ID: {detail.taskReferenceId}</p>
            </div>
            <dl className="grid grid-cols-2 gap-3 border-t border-[var(--line)] pt-3 md:grid-cols-3">
              <div className="min-w-0">
                <dt className="text-sm text-[var(--muted)]">Company</dt>
                <dd className="font-medium [overflow-wrap:anywhere]">{detail.companyName}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-sm text-[var(--muted)]">Shop / site</dt>
                <dd className="font-medium [overflow-wrap:anywhere]">{detail.subcategoryName ?? (detail.departmentName ? 'Company-wide' : 'Unspecified')}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-sm text-[var(--muted)]">Department</dt>
                <dd className="font-medium [overflow-wrap:anywhere]">{detail.departmentName ?? 'Unspecified'}</dd>
              </div>
            </dl>
            <div className="grid gap-1 border-t border-[var(--line)] pt-3">
              <h3 className="text-sm font-semibold">Task description</h3>
              <p className="text-sm whitespace-pre-wrap text-[var(--muted)] [overflow-wrap:anywhere]">
                {assistanceTaskDescription(detail) || 'No description provided.'}
              </p>
            </div>
          </section> : null}
          <section aria-label="Conversation" className="grid gap-2.5">
            {compact ? null : <h2 className="font-semibold">Conversation</h2>}
            <ol aria-label="Messages" className="grid gap-2">
              {detail.messages.map((message) => (
                <li key={message.id} className={`min-w-0 rounded-xl border border-[var(--line)] px-3 py-3 sm:px-4 ${message.fromRequester ? 'bg-[var(--surface-strong)]' : 'bg-[var(--workspace-accent-soft)]'}`}>
                  {compact ? (
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]"><strong>{message.sender}:</strong>{' '}{message.content}</p>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                        <p className="min-w-0 text-sm [overflow-wrap:anywhere]">
                          <strong>{message.fromRequester ? 'Request' : 'Reply'}</strong>
                          <span className={`ml-2 ${message.own ? 'text-[var(--muted)]' : 'font-bold text-[var(--text)]'}`}>
                            {message.sender}
                          </span>
                        </p>
                        <time className="text-xs text-[var(--muted)]" dateTime={message.createdAt}>{formatDateTimeInIndia(message.createdAt)}</time>
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{message.content}</p>
                    </>
                  )}
                </li>
              ))}
            </ol>
          </section>
          {detail.total > detail.perPage ? <PaginationBar itemLabel="Messages" {...detail}
            totalPages={Math.ceil(detail.total / detail.perPage)} busy={requestedPage !== page}
            onPageChange={(next) => setPage(next === Math.ceil(detail.total / detail.perPage) ? undefined : next)} /> : null}
          {!detail.sent && !detail.replied ? <AssistanceMessageForm compactReply={compact} onSubmit={reply} /> : (
            <p role="status" className="text-sm text-[var(--muted)] [overflow-wrap:anywhere]">
              {detail.replied ? (detail.sent ? 'Reply received' : 'Reply sent') : `Waiting for ${detail.recipientName} to reply.`}
            </p>
          )}
        </>
      ) : null}
    </div>
  );
}
