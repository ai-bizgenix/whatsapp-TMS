'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Task } from '../dashboard/types';
import { showSuccessToast } from '../lib/customToast';
import { useLatestRequest } from '../lib/useLatestRequest';
import { TemporaryEmployeeBadge } from './TaskAssigneeNames';
import { taskStatusLabels } from './task-presentation';
import { saveTemporaryTaskProgress, taskProgressNoteLimit } from './task-progress';
import styles from './tasks.module.css';

type Action = 'PROGRESS' | 'COMPLETED' | 'INCOMPLETE';
const field = 'workspace-field mt-1 block min-h-11 w-full rounded-lg border px-3 py-2 text-base sm:text-sm';

export function TemporaryTaskProgress({ task, supervisor, onSaved }: {
  task: Task;
  supervisor: boolean;
  onSaved: (task: Task) => void;
}) {
  const [assignmentId, setAssignmentId] = useState<string>();
  const [action, setAction] = useState<Action>('PROGRESS');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const outcomeField = useRef<HTMLSelectElement>(null);
  const retry = useRef<{ signature: string; key: string }>(null);
  const requests = useLatestRequest();
  useEffect(() => {
    if (assignmentId) outcomeField.current?.focus();
  }, [assignmentId]);
  const assignments = task.temporaryEmployees ?? [];
  if (!assignments.length) return null;
  const needsSupervisor = !supervisor && assignments.some((row) => row.status === 'IN_PROGRESS' && !row.assignedSupervisorName);

  function reset(next?: string) {
    setAssignmentId(next);
    setAction('PROGRESS');
    setNote('');
    setReason('');
    setError('');
    retry.current = null;
    if (!next) requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const selected = assignments.find((row) => row.assignmentId === assignmentId && row.canRecordProgress);
    if (!supervisor || pending.current || !selected) return;
    const fields = {
      action,
      note: note.trim(),
      ...(action === 'INCOMPLETE' ? { incompleteReason: reason.trim() } : {}),
    };
    if (!fields.note) {
      setError('Enter a progress note.');
      return;
    }
    if (action === 'INCOMPLETE' && (fields.incompleteReason?.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3) {
      setError('Enter an incomplete reason using at least three letters or numbers.');
      return;
    }
    const request = requests.begin();
    const signature = JSON.stringify([assignmentId, fields]);
    if (retry.current?.signature !== signature) retry.current = { signature, key: crypto.randomUUID() };
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const updated = await saveTemporaryTaskProgress(task, selected.assignmentId, { ...fields, requestKey: retry.current.key }, request.signal);
      if (!request.isCurrent()) return;
      reset();
      onSaved(updated);
      showSuccessToast('Progress saved', 'The update was added to task history.');
    } catch (failure) {
      if (request.isCurrent()) setError(failure instanceof Error ? failure.message : 'Could not save progress.');
    } finally {
      pending.current = false;
      if (request.isCurrent()) setSaving(false);
    }
  }

  return (
    <section aria-label="Temporary assignment progress" className="workspace-panel min-w-0 space-y-3 p-4 sm:p-5">
      <h2 ref={heading} tabIndex={-1} className="font-semibold">Temporary assignment progress</h2>
      {needsSupervisor ? <p className="text-sm text-[var(--muted)]">
        Assign one eligible Supervisor under Regular employees so they can record progress.
      </p> : null}
      <ul className="grid gap-2">
        {assignments.map((assignment) => {
          const status = assignment.status ?? task.status;
          const editable = supervisor && assignment.canRecordProgress === true;
          const open = editable && assignmentId === assignment.assignmentId;
          return (
            <li key={assignment.assignmentId} className="min-w-0 rounded-lg border border-[var(--line)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                  <p className="font-medium">{assignment.name}{' '}<TemporaryEmployeeBadge />
                    {assignment.active ? null : <span className="text-sm text-[var(--muted)]"> (archived)</span>}
                  </p>
                  <p className="text-sm text-[var(--muted)]">{assignment.assignedSupervisorName || 'No Supervisor assigned'}</p>
                </div>
                <span className={styles.status} data-status={status}>{taskStatusLabels[status]}</span>
                {editable && !open ? <button type="button" className="overview-outline-action min-h-11" disabled={saving || Boolean(assignmentId)}
                  onClick={() => reset(assignment.assignmentId)}>Record progress</button> : null}
              </div>
              {open ? (
                <form onSubmit={(event) => void save(event)} className="mt-3 grid gap-3" aria-busy={saving}>
                  <label className="block text-sm font-medium">
                    Outcome
                    <select ref={outcomeField} className={field} value={action} disabled={saving} onChange={(event) => setAction(event.target.value as Action)}>
                      <option value="PROGRESS">In progress</option>
                      <option value="COMPLETED">Completed</option>
                      <option value="INCOMPLETE">Incomplete</option>
                    </select>
                  </label>
                  <label className="block text-sm font-medium">
                    Progress note
                    <textarea className={field} value={note} onChange={(event) => setNote(event.target.value)}
                      maxLength={taskProgressNoteLimit} rows={3} required disabled={saving} />
                  </label>
                  {action === 'INCOMPLETE' ? <label className="block text-sm font-medium">
                    Incomplete reason
                    <textarea className={field} value={reason} onChange={(event) => setReason(event.target.value)}
                      maxLength={taskProgressNoteLimit} rows={2} required disabled={saving} />
                  </label> : null}
                  {error ? <p className="text-sm text-[var(--danger)]" role="alert">{error}</p> : null}
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" className="workspace-primary min-h-11" disabled={saving}>{saving ? 'Saving…' : 'Save progress'}</button>
                    <button type="button" className="overview-outline-action min-h-11" disabled={saving} onClick={() => reset()}>Cancel</button>
                  </div>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
