'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { indiaCalendarDate } from '../lib/date';
import { useLatestRequest } from '../lib/useLatestRequest';
import { newRepeatRequestId as newRequestId } from './task-repeat';

export type RescheduleTarget = {
  taskId: string;
  companyId: string;
  assignmentId: string;
  title: string;
  assigneeName?: string;
};

export function RequestRescheduleDialog({ target, onClose, onCreated, onConflict }: {
  target: RescheduleTarget;
  onClose: () => void;
  onCreated: () => void;
  onConflict: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dateField = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const requests = useLatestRequest();
  const sending = useRef(false);
  const retry = useRef<{ date: string; reason: string; key: string }>(null);
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const minimumDate = indiaCalendarDate(Date.now() + 86_400_000);

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    dateField.current?.focus();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || conflict) return;
    const message = reason.trim();
    if (!message || !date || date <= indiaCalendarDate()) {
      setError(!message ? 'Enter a reason for rescheduling.' : 'Choose a future date in Kolkata.');
      return;
    }
    sending.current = true;
    setPending(true);
    setError('');
    const request = requests.begin();
    try {
      if (retry.current?.date !== date || retry.current.reason !== message) {
        retry.current = { date, reason: message, key: newRequestId() };
      }
      await api(`/tasks/${encodeURIComponent(target.taskId)}/assignments/${encodeURIComponent(target.assignmentId)}/reschedule-requests`, {
        method: 'POST', headers: { 'x-company-id': target.companyId }, signal: request.signal,
        body: JSON.stringify({ requestedDate: date, reason: message, idempotencyKey: retry.current.key }),
      });
      if (request.isCurrent()) onCreated();
    } catch (failure) {
      if (!request.isCurrent()) return;
      setError(failure instanceof Error ? failure.message : 'Unable to submit your request. Try again.');
      if (failure instanceof ApiError && [403, 404, 409].includes(failure.status)) {
        // Midnight can invalidate the date between client validation and the database write.
        setConflict(failure.status !== 409 || date > indiaCalendarDate());
        onConflict();
      }
    } finally {
      sending.current = false;
      if (request.isCurrent()) setPending(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose}
      onCancel={(event) => { if (sending.current) event.preventDefault(); }}
      className="workspace-popover fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-md overflow-y-auto overscroll-contain p-4 backdrop:bg-slate-950/40 sm:p-5">
      <h2 id={titleId} className="text-lg font-semibold">Request Reschedule</h2>
      <p className="mt-1 text-sm text-[var(--muted)] [overflow-wrap:anywhere]">{target.title}{target.assigneeName && ' · ' + target.assigneeName}</p>
      <form className="mt-4 space-y-3" aria-busy={pending} onSubmit={(event) => void submit(event)}>
        <label className="block space-y-1 text-sm font-semibold">
          <span>New expected date</span>
          <input ref={dateField} required type="date" min={minimumDate} value={date} disabled={pending || conflict}
            onChange={(event) => setDate(event.target.value)} className="workspace-field h-11 w-full rounded-lg border px-3 font-normal" />
        </label>
        <label className="block space-y-1 text-sm font-semibold">
          <span>Reason</span>
          <textarea required maxLength={2000} rows={3} value={reason} disabled={pending || conflict}
            onChange={(event) => setReason(event.target.value)} className="workspace-field w-full rounded-lg border p-3 font-normal" />
        </label>
        {error ? <p role="alert" className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="overview-outline-action min-h-11" disabled={pending} onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" className="workspace-primary workspace-compact-action" disabled={pending || conflict}>{pending ? 'Submitting…' : 'Submit Request'}</button>
        </div>
      </form>
    </dialog>
  );
}
