'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Task } from '../dashboard/types';
import { api } from '../lib/api';
import { useLatestRequest } from '../lib/useLatestRequest';

export function TaskDeleteDialog({ task, onClose, onDeleted }: {
  task: Pick<Task, 'id' | 'companyId' | 'title'>;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const titleId = useId();
  const questionId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const requests = useLatestRequest();

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    cancelButton.current?.focus();
  }, []);

  async function remove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError('');
    const request = requests.begin();
    try {
      await api<void>('/tasks/' + encodeURIComponent(task.id), {
        method: 'DELETE', headers: { 'x-company-id': task.companyId }, signal: request.signal,
      });
      if (request.isCurrent()) onDeleted();
    } catch (failure) {
      if (request.isCurrent()) setError(failure instanceof Error ? failure.message : 'Could not delete the task. Try again.');
    } finally {
      inFlight.current = false;
      if (request.isCurrent()) setPending(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={questionId} onClose={onClose}
      onCancel={(event) => { if (inFlight.current) event.preventDefault(); }}
      className="workspace-popover fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-md overflow-y-auto overscroll-contain p-4 backdrop:bg-slate-950/40 sm:p-5">
      <h2 id={titleId} className="text-lg font-semibold">Delete task</h2>
      <p id={questionId} className="mt-2 text-sm [overflow-wrap:anywhere]">
        Do you really want to delete the task: <strong>{task.title}</strong>?
      </p>
      <form className="mt-4 space-y-3" aria-busy={pending} onSubmit={(event) => void remove(event)}>
        {error ? <p role="alert" className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button ref={cancelButton} type="button" className="overview-outline-action min-h-11" disabled={pending}
            onClick={() => dialog.current?.close()}>No</button>
          <button type="submit" className="overview-outline-action min-h-11 text-[var(--danger)]" disabled={pending}>
            {pending ? 'Deleting…' : 'Yes'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
