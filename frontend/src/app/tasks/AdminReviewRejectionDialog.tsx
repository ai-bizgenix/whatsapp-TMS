import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../lib/api';
import { hierarchyMessageLimit } from './task-hierarchy';
import { reviewEmployeeName, type HierarchyReviewItem } from './task-hierarchy-data';
import styles from './SupervisorTaskReviews.module.css';

type ReviewTarget = Pick<HierarchyReviewItem, 'id' | 'revision'>;
export type AdminRejectionTarget = { kind: 'individual' | 'bulk'; items: readonly HierarchyReviewItem[] };

export type AdminRejectionSubmission =
  | { kind: 'individual'; item: ReviewTarget; remark: string }
  | { kind: 'bulk'; items: ReviewTarget[]; commonRemark: string }
  | { kind: 'bulk'; items: (ReviewTarget & { remark: string })[]; commonRemark?: never };

const actionClass = `overview-outline-action ${styles.action}`;
const fieldClass = `workspace-field ${styles.field} text-base`;

export function AdminReviewRejectionDialog({ target, currentItems, pending, onClose, onSubmit }: {
  target: AdminRejectionTarget;
  currentItems: readonly HierarchyReviewItem[];
  pending: boolean;
  onClose: () => void;
  onSubmit: (submission: AdminRejectionSubmission) => Promise<boolean>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const firstField = useRef<HTMLTextAreaElement>(null);
  const inFlight = useRef(false);
  const titleId = useId();
  const contextId = useId();
  const fieldId = useId();
  const modeName = useId();
  const validationId = useId();
  const [mode, setMode] = useState<'common' | 'individual'>('common');
  const [commonRemark, setCommonRemark] = useState('');
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [revisions, setRevisions] = useState(() => new Map(target.items.map(({ id, revision }) => [id, revision])));

  const bulk = target.kind === 'bulk';
  const separate = bulk && mode === 'individual';
  const title = bulk ? 'Bulk Not Approve' : 'Not Approve';
  const busy = pending || saving;
  const byId = new Map(currentItems.map((item) => [item.id, item]));
  const current = target.items.flatMap(({ id }) => {
    const item = byId.get(id);
    return item?.active && item.stage === 'ADMIN_REVIEW' ? [item] : [];
  });
  const unavailable = !target.items.length || current.length !== target.items.length;
  const changed = !unavailable && current.some(({ id, revision }) => revisions.get(id) !== revision);
  const firstInvalid = separate ? target.items.find(({ id }) => !remarks[id]?.trim()) : undefined;
  const commonMissing = !separate && !commonRemark.trim();
  const invalid = attempted && Boolean(firstInvalid || commonMissing);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    firstField.current?.focus({ preventScroll: true });
  }, []);

  function switchMode(next: 'common' | 'individual') {
    setMode(next);
    setAttempted(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || inFlight.current || unavailable || changed) return;
    setAttempted(true);
    setError('');
    if (firstInvalid || commonMissing) {
      const name = firstInvalid ? firstInvalid.id : 'commonRemark';
      const field = form.current?.elements.namedItem(name);
      if (field instanceof HTMLElement) field.focus();
      return;
    }

    const items = target.items.map(({ id, revision }) => ({ id, revision: revisions.get(id) ?? revision }));
    const message = commonRemark.trim();
    const submission: AdminRejectionSubmission = !bulk
      ? { kind: 'individual', item: items[0], remark: message }
      : separate
        ? { kind: 'bulk', items: items.map((item) => ({ ...item, remark: remarks[item.id].trim() })) }
        : { kind: 'bulk', items, commonRemark: message };
    inFlight.current = true;
    setSaving(true);
    try {
      if (await onSubmit(submission)) dialog.current?.close();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'Could not save the rejection. Try again.');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const selected = target.items[0];
  return (
    <dialog ref={dialog} className={`workspace-panel ${styles.dialog}`} aria-labelledby={titleId}
      aria-describedby={contextId} onClose={onClose}
      onCancel={(event) => { if (busy || inFlight.current) event.preventDefault(); }}>
      <h2 id={titleId}>{title}</h2>
      <p id={contextId} className={styles.context}>
        {bulk ? `${target.items.length} ${target.items.length === 1 ? 'review' : 'reviews'} selected`
          : selected && `${selected.title} — ${reviewEmployeeName(selected)}`}
      </p>
      <form ref={form} className={styles.form} aria-busy={busy} noValidate onSubmit={(event) => void submit(event)}>
        {bulk ? (
          <fieldset className="min-w-0" disabled={busy}>
            <legend className="text-sm font-semibold">Remark type</legend>
            <div className="flex flex-wrap gap-x-4">
              <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                <input type="radio" name={modeName} checked={mode === 'common'} onChange={() => switchMode('common')}
                  className="size-4 accent-[var(--workspace-primary)]" />
                Common remark
              </label>
              <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                <input type="radio" name={modeName} checked={mode === 'individual'} onChange={() => switchMode('individual')}
                  className="size-4 accent-[var(--workspace-primary)]" />
                Individual remarks
              </label>
            </div>
          </fieldset>
        ) : null}
        {separate ? (
          <ul className="grid min-w-0 gap-3">
            {target.items.map((item) => {
              const { id, title: task } = item;
              const inputId = `${fieldId}-${id}`;
              const fieldInvalid = attempted && !remarks[id]?.trim();
              return (
                <li key={id} className="grid min-w-0 gap-1">
                  <label htmlFor={inputId} className="text-sm font-semibold">
                    <span className="sr-only">Rejection remark for </span>{task} — {reviewEmployeeName(item)}
                  </label>
                  <textarea id={inputId} name={id} className={fieldClass} rows={2} value={remarks[id] ?? ''}
                    disabled={busy} required maxLength={hierarchyMessageLimit} aria-invalid={fieldInvalid || undefined}
                    aria-describedby={fieldInvalid ? validationId : undefined}
                    onChange={(event) => {
                      const remark = event.target.value;
                      setRemarks((previous) => ({ ...previous, [id]: remark }));
                    }} />
                </li>
              );
            })}
          </ul>
        ) : (
          <>
            <label htmlFor={fieldId}>{bulk ? 'Common remark' : 'Rejection remark'}</label>
            <textarea ref={firstField} id={fieldId} name="commonRemark" className={fieldClass} rows={3} value={commonRemark}
              disabled={busy} required maxLength={hierarchyMessageLimit} aria-invalid={invalid || undefined}
              aria-describedby={invalid ? validationId : undefined} onChange={(event) => setCommonRemark(event.target.value)} />
            {bulk ? (
              <details>
                <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Show selected reviews</summary>
                <ul className="list-disc space-y-1 ps-5 text-sm">
                  {target.items.map((item) => <li key={item.id}>{item.title} — {reviewEmployeeName(item)}</li>)}
                </ul>
              </details>
            ) : null}
          </>
        )}
        {invalid ? <p id={validationId} className={styles.error} role="alert">
          {separate ? 'Enter a rejection remark for every selected item.' : 'Enter a rejection remark.'}
        </p> : null}
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        {!busy && unavailable ? <p className={styles.error} role="alert">
          A selected review is no longer available. Close this dialog to review the current selection.
        </p> : null}
        {!busy && changed ? (
          <div>
            <p className={styles.error} role="alert">The selected reviews changed. Your remarks are still here.</p>
            <button type="button" className={actionClass} onClick={() => {
              setRevisions(new Map(current.map(({ id, revision }) => [id, revision])));
              setError('');
              form.current?.querySelector('textarea')?.focus({ preventScroll: true });
            }}>Use latest review revisions</button>
          </div>
        ) : null}
        <div className={styles.actions}>
          <button type="button" className={actionClass} disabled={busy} onClick={() => {
            if (!inFlight.current) dialog.current?.close();
          }}>Cancel</button>
          <button type="submit" className={`${actionClass} ${styles.reject}`} disabled={busy || unavailable || changed}>
            {busy ? 'Saving…' : title}
          </button>
        </div>
      </form>
    </dialog>
  );
}
