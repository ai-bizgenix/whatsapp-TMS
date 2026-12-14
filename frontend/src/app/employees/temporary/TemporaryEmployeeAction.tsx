'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { useLatestRequest } from '../../lib/useLatestRequest';
import {
  archiveWarning,
  directoryTaskPath,
  temporaryEmployeePath,
  type DirectoryEmployee,
  type TemporaryEmployeeTasks,
} from '../temporary-directory';

export type EmployeeAction = 'edit' | 'archive' | 'restore';

const modalLabel = { edit: 'Edit name', archive: 'Archive employee', restore: 'Restore employee' };
const submitLabel = { edit: 'Save name', archive: 'Archive employee', restore: 'Restore employee' };

export function TemporaryEmployeeAction({ employee, action, onClose, onSaved }: {
  employee: DirectoryEmployee;
  action: EmployeeAction;
  onClose: () => void;
  onSaved: (employee: DirectoryEmployee, action: EmployeeAction) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const initialFocus = useRef<HTMLElement>(null);
  const submitting = useRef(false);
  const titleId = useId();
  const confirmationId = useId();
  const errorId = useId();
  const [name, setName] = useState(employee.name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [readAttempt, setReadAttempt] = useState(0);
  const [check, setCheck] = useState<{ incompleteTasks: number } | { error: string }>();
  const checkRequests = useLatestRequest();
  const writeRequests = useLatestRequest();
  const archiving = action === 'archive';
  const editing = action === 'edit';

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    initialFocus.current?.focus();
  }, []);

  useEffect(() => {
    if (!archiving) return;
    const request = checkRequests.begin();
    void api<TemporaryEmployeeTasks>(directoryTaskPath(employee.id) + '?page=1&perPage=1', {
      headers: { 'x-company-id': employee.companyId }, signal: request.signal,
    }).then((data) => {
      if (!request.isCurrent()) return;
      const count = data.summary?.incompleteActiveTasks;
      if (Number.isInteger(count) && count >= 0) setCheck({ incompleteTasks: count });
      else setCheck({ error: 'Unfinished task information is unavailable.' });
    }).catch((failure: unknown) => {
      if (request.isCurrent()) setCheck({ error: failure instanceof Error ? failure.message : 'Unable to check unfinished tasks.' });
    });
    return request.cancel;
  }, [archiving, checkRequests, employee.companyId, employee.id, readAttempt]);

  const warning = check && 'incompleteTasks' in check ? archiveWarning(check.incompleteTasks) : null;
  const canSubmit = !archiving || (!!check && 'incompleteTasks' in check);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !canSubmit) return;
    const nextName = name.trim();
    if (editing && (!nextName || nextName.length > 120 || nextName.includes('\u0000'))) {
      setError('Enter an employee name of up to 120 characters.');
      initialFocus.current?.focus();
      return;
    }
    setError('');
    setPending(true);
    submitting.current = true;
    const request = writeRequests.begin();
    try {
      const employeePath = temporaryEmployeePath(employee.id);
      const updated = await api<DirectoryEmployee>(editing ? employeePath : employeePath + '/' + action, {
        headers: { 'x-company-id': employee.companyId },
        method: 'PATCH',
        body: editing ? JSON.stringify({ name: nextName }) : undefined,
        signal: request.signal,
      });
      if (!request.isCurrent()) return;
      dialog.current?.close();
      onSaved(updated, action);
    } catch (failure) {
      if (request.isCurrent()) setError(failure instanceof Error ? failure.message : 'Unable to save changes.');
    } finally {
      submitting.current = false;
      if (request.isCurrent()) setPending(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={confirmationId}
      onClose={onClose}
      onCancel={(event) => { if (submitting.current) event.preventDefault(); }}
      className="workspace-popover fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-md overflow-y-auto overscroll-contain p-4 backdrop:bg-slate-950/40 sm:p-5"
    >
      <h2 id={titleId} className="text-lg font-semibold">{modalLabel[action]}</h2>
      <p id={confirmationId} className="mt-1 text-sm text-[var(--muted)] [overflow-wrap:anywhere]">
        {employee.name} · Temporary employee
      </p>
      <form className="mt-4 space-y-3" onSubmit={(event) => void save(event)}>
        {editing ? (
          <label className="block text-sm font-medium">
            Employee name
            <input
              ref={(node) => { initialFocus.current = node; }}
              className="workspace-field mt-1 min-h-11 w-full rounded-lg border px-3 text-base sm:text-sm"
              value={name}
              onChange={(event) => { setName(event.target.value); setError(''); }}
              disabled={pending}
              maxLength={120}
              required
              aria-invalid={!!error || undefined}
              aria-describedby={error ? errorId : undefined}
            />
          </label>
        ) : archiving ? (
          <>
            <p className="text-sm">Archiving removes this employee from new assignment options. Existing tasks, progress notes, and history are kept.</p>
            {!check ? <p role="status" className="text-sm text-[var(--muted)]">Checking for unfinished tasks…</p> : null}
            {check && 'error' in check ? (
              <div className="space-y-1">
                <p role="alert" className="text-sm text-[var(--danger)]">{check.error}</p>
                <button type="button" className="overview-outline-action min-h-11"
                  onClick={() => { setCheck(undefined); setReadAttempt((value) => value + 1); }}>Retry task check</button>
              </div>
            ) : null}
            {warning ? <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-medium text-amber-950">{warning}</p> : null}
          </>
        ) : <p className="text-sm">Restore this employee to make them available for new assignments in the same department.</p>}
        {error ? <p id={errorId} role="alert" className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="overview-outline-action min-h-11" disabled={pending}
            ref={(node) => { if (!editing) initialFocus.current = node; }}
            onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" disabled={pending || !canSubmit}
            className={`min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50 ${archiving ? 'bg-[var(--danger)] text-white hover:brightness-90' : 'workspace-primary'}`}>
            {pending ? 'Saving…' : submitLabel[action]}
          </button>
        </div>
      </form>
    </dialog>
  );
}
