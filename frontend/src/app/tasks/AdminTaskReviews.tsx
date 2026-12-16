import { PhotoIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { Task } from '../dashboard/types';
import { ApiError, apiBlob } from '../lib/api';
import { AdminReviewRejectionDialog } from './AdminReviewRejectionDialog';
import type { AdminRejectionSubmission } from './AdminReviewRejectionDialog';
import { openTaskReviewPhoto } from './TaskReviewPhoto';
import { hierarchyBulkLimit, hierarchyMessageLimit } from './task-hierarchy';
import { reviewEmployeeName } from './task-hierarchy-data';
import type { HierarchyEvent, HierarchyReviewItem, TaskHierarchy } from './task-hierarchy-data';
import { useAdminTaskHierarchy } from './useAdminTaskHierarchy';
import styles from './SupervisorTaskReviews.module.css';
import taskStyles from './tasks.module.css';
import adminStyles from './AdminTaskReviews.module.css';

type ReviewTarget = Pick<HierarchyReviewItem, 'id' | 'revision'>;
type ReviewRow = { items: HierarchyReviewItem[]; submitted: SubmittedSupervisorUpdate[] };
type SubmittedSupervisorUpdate = NonNullable<TaskHierarchy['submittedSupervisorUpdates']>[number];
type ScopedTasks = Map<string, Map<string, ReviewRow>>;
type Selection = { key: string; companyId: string; ids: Set<string> };

const actionClass = 'overview-outline-action ' + styles.action;
const rejectClass = actionClass + ' ' + styles.reject;
const iconActionClass = 'overview-text-action ' + taskStyles.taskUpdatePhoto;

function isRejectable(item: HierarchyReviewItem) {
  return item.active && item.stage === 'ADMIN_REVIEW';
}

function isAdminEvidence(item: HierarchyReviewItem) {
  if (item.supervisorReportId) return item.stage === 'ADMIN_REVIEW' || item.stage === 'SUPERVISOR_REWORK';
  return item.supervisorUserId === null && (item.stage === 'ADMIN_REVIEW' || item.stage === 'EMPLOYEE_REWORK');
}

function submittedSupervisorNotes(item: HierarchyReviewItem) {
  if (!item.supervisorReportId) return [];
  const submitted = item.events.findLastIndex(({ type, reportId }) =>
    type === 'SUPERVISOR_APPROVED' && reportId === item.supervisorReportId);
  return submitted < 0 ? [] : item.events.slice(0, submitted).filter(
    ({ type, message }) => type === 'SUPERVISOR_UPDATE' && Boolean(message),
  );
}

function reviewRows(dataByCompany: ReadonlyMap<string, TaskHierarchy>) {
  const companies: ScopedTasks = new Map();
  for (const [companyId, data] of dataByCompany) {
    const tasks = new Map<string, ReviewRow>();
    companies.set(companyId, tasks);

    function getRow(taskId: string) {
      const row = tasks.get(taskId) ?? { items: [], submitted: [] };
      tasks.set(taskId, row);
      return row;
    }

    for (const item of data.items) {
      if (isAdminEvidence(item)) getRow(item.taskId).items.push(item);
    }
    const seenAssignments = new Set<string>();
    for (const update of data.submittedSupervisorUpdates ?? []) {
      if (seenAssignments.has(update.assignmentId)) continue;
      seenAssignments.add(update.assignmentId);
      getRow(update.taskId).submitted.push(update);
    }
  }
  return companies;
}

export function useAdminTaskReviews(
  companyIds: readonly string[],
  viewerId: string | undefined,
  tasks: readonly Pick<Task, 'id' | 'companyId'>[],
  viewKey: string,
  onRefreshTasks: () => void,
  focusSearch: () => void,
) {
  const controls = useAdminTaskHierarchy(companyIds, viewerId);
  const rowsByCompany = useMemo(() => reviewRows(controls.dataByCompany), [controls.dataByCompany]);
  const key = JSON.stringify([viewKey, viewerId, companyIds]);
  const [selection, setSelection] = useState<Selection>();
  const [bulkTarget, setBulkTarget] = useState<{ key: string; companyId: string; items: HierarchyReviewItem[] }>();
  const [notice, setNotice] = useState<{ key: string; message: string }>();
  const currentSelection = selection?.key === key ? selection : undefined;
  const bulk = bulkTarget?.key === key && !controls.errorsByCompany.has(bulkTarget.companyId) ? bulkTarget : undefined;
  const eligibleByCompany = new Map<string, HierarchyReviewItem[]>();
  for (const { id, companyId } of tasks) {
    if (controls.errorsByCompany.has(companyId)) continue;
    const items = rowsByCompany.get(companyId)?.get(id)?.items.filter(isRejectable);
    if (items?.length) {
      const eligible = eligibleByCompany.get(companyId) ?? [];
      eligible.push(...items);
      eligibleByCompany.set(companyId, eligible);
    }
  }
  const visibleSelection = currentSelection && eligibleByCompany.get(currentSelection.companyId)
    ?.some(({ id }) => currentSelection.ids.has(id)) ? currentSelection : undefined;
  const selectionCompany = visibleSelection?.companyId ??
    (eligibleByCompany.size === 1 ? eligibleByCompany.keys().next().value : undefined);
  const eligible = selectionCompany ? eligibleByCompany.get(selectionCompany) ?? [] : [];
  const selected = eligible.filter(({ id }) => visibleSelection?.ids.has(id));
  const overLimit = selected.length > hierarchyBulkLimit;

  function select(companyId: string, itemId: string, checked: boolean) {
    setSelection((previous) => {
      if (!checked && (previous?.key !== key || previous.companyId !== companyId)) return previous;
      const ids = new Set(previous?.key === key && previous.companyId === companyId ? previous.ids : []);
      if (checked) ids.add(itemId);
      else ids.delete(itemId);
      return ids.size ? { key, companyId, ids } : undefined;
    });
  }

  function finishRejection(message: string) {
    setNotice({ key, message });
    onRefreshTasks();
  }

  async function reject(companyId: string, item: ReviewTarget, remark: string) {
    const result = await controls.reject(companyId, item, remark);
    if (!result) return false;
    select(companyId, item.id, false);
    finishRejection('Rejection saved.');
    return true;
  }

  async function submitBulk(submission: AdminRejectionSubmission) {
    if (!bulk || submission.kind !== 'bulk') return false;
    if (!await controls.rejectBulk(bulk.companyId, submission.items, submission.commonRemark)) return false;
    setSelection(undefined);
    finishRejection('Rejection saved for ' + submission.items.length + (submission.items.length === 1 ? ' review.' : ' reviews.'));
    return true;
  }

  return {
    ...controls, rowsByCompany, selectionCompany, eligible, selected, overLimit, select, reject, bulk, submitBulk, focusSearch,
    notice: notice?.key === key ? notice.message : undefined,
    selectAll() {
      if (selectionCompany) setSelection({ key, companyId: selectionCompany, ids: new Set(eligible.map(({ id }) => id)) });
    },
    clearSelection() { setSelection(undefined); },
    openBulk() {
      if (selectionCompany && selected.length && !overLimit) setBulkTarget({ key, companyId: selectionCompany, items: selected });
    },
    closeBulk() { setBulkTarget(undefined); },
  };
}

type Reviews = ReturnType<typeof useAdminTaskReviews>;

export function AdminTaskReviewActions({ reviews }: { reviews: Reviews }) {
  const limitId = useId();
  const bulkTrigger = useRef<HTMLButtonElement>(null);

  function closeBulk() {
    reviews.closeBulk();
    requestAnimationFrame(() => {
      if (bulkTrigger.current && !bulkTrigger.current.disabled) bulkTrigger.current.focus({ preventScroll: true });
      else reviews.focusSearch();
    });
  }

  return (
    <>
      {reviews.selected.length || reviews.errorsByCompany.size || reviews.notice ? (
        <div className={adminStyles.toolbar}>
          {reviews.selected.length ? (
            <div className={styles.actions} role="group" aria-label="Review selection">
              <span className={styles.context} role="status">{reviews.selected.length} selected</span>
              <button type="button" className={actionClass} onClick={reviews.selectAll}
                disabled={reviews.pending || reviews.selected.length === reviews.eligible.length}>Select All</button>
              <button type="button" className={actionClass} onClick={reviews.clearSelection}
                disabled={reviews.pending || !reviews.selected.length}>Clear Selection</button>
              <button type="button" className={rejectClass} ref={bulkTrigger} onClick={reviews.openBulk}
                aria-describedby={reviews.overLimit ? limitId : undefined}
                disabled={reviews.pending || !reviews.selected.length || reviews.overLimit}>Bulk Not Approve</button>
            </div>
          ) : null}
          {reviews.overLimit ? <p id={limitId} className={styles.error}>Select {hierarchyBulkLimit} or fewer reviews for one bulk rejection.</p> : null}
          {reviews.notice ? <p role="status" className={styles.notice}>{reviews.notice}</p> : null}
          {reviews.errorsByCompany.size ? (
            <div className={styles.loadError}>
              <p role="alert" className={styles.error}>Could not load updates for every company.</p>
              <button type="button" className={actionClass} disabled={reviews.loading || reviews.pending}
                onClick={() => void reviews.refresh()}>Retry updates</button>
            </div>
          ) : null}
        </div>
      ) : null}
      {reviews.bulk ? (
        <AdminReviewRejectionDialog target={{ kind: 'bulk', items: reviews.bulk.items }}
          currentItems={reviews.eligible} pending={reviews.pending} onClose={closeBulk} onSubmit={reviews.submitBulk} />
      ) : null}
    </>
  );
}

function AdminRejectionEditor({ id, item, initialRevision, pending, onClose, onSave }: {
  id: string;
  item: HierarchyReviewItem;
  initialRevision: number;
  pending: boolean;
  onClose: (saved?: boolean) => void;
  onSave: (target: ReviewTarget, remark: string) => Promise<boolean>;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const saving = useRef(false);
  const [remark, setRemark] = useState('');
  const [revision, setRevision] = useState(initialRevision);
  const [error, setError] = useState('');
  const available = isRejectable(item);
  const changed = revision !== item.revision;

  useEffect(() => { field.current?.focus({ preventScroll: true }); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || saving.current || !available || changed) return;
    if (!remark.trim()) {
      setError('Enter a rejection reason.');
      field.current?.focus();
      return;
    }
    setError('');
    saving.current = true;
    try {
      if (await onSave({ id: item.id, revision }, remark.trim())) onClose(true);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'Could not save the rejection. Try again.');
    } finally {
      saving.current = false;
    }
  }

  return (
    <form id={id} aria-label="Not Approve" aria-busy={pending} className={styles.form + ' ' + styles.inlineEditor}
      onSubmit={(event) => void submit(event)} onKeyDown={(event) => {
        if (event.key !== 'Escape' || pending || saving.current) return;
        event.preventDefault();
        onClose();
      }}>
      <label htmlFor={id + '-reason'}>Rejection reason</label>
      <textarea id={id + '-reason'} ref={field} className={'workspace-field ' + styles.field + ' text-base'}
        value={remark} onChange={(event) => { setRemark(event.target.value); setError(''); }} rows={2}
        required maxLength={hierarchyMessageLimit} disabled={pending || !available} />
      {!available ? <p role="alert" className={styles.error}>This update is no longer awaiting Admin review.</p> : null}
      {available && changed ? (
        <div className={styles.loadError}>
          <p role="alert" className={styles.error}>This update changed. Review the latest version before rejecting it.</p>
          <button type="button" className={actionClass} disabled={pending} onClick={() => {
            setRevision(item.revision);
            setError('');
            field.current?.focus({ preventScroll: true });
          }}>Use latest review revision</button>
        </div>
      ) : null}
      {error && available && !changed ? <p role="alert" className={styles.error}>{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={actionClass} disabled={pending} onClick={() => onClose()}>Cancel</button>
        <button type="submit" className={rejectClass} disabled={pending || !available || changed}>Not Approve</button>
      </div>
    </form>
  );
}

function UpdatePhoto({ id, label, readPhoto }: {
  id: string;
  label: string;
  readPhoto: (id: string, signal: AbortSignal) => Promise<Blob>;
}) {
  return (
    <button type="button" className={adminStyles.photo + ' ' + taskStyles.taskUpdatePhoto}
      aria-label={label} title={label} onClick={() => void openTaskReviewPhoto({ itemId: id, readPhoto })}>
      <PhotoIcon aria-hidden="true" className="size-4" />
    </button>
  );
}

function AdminReviewItem({ companyId, item, reviews }: { companyId: string; item: HierarchyReviewItem; reviews: Reviews }) {
  const editorId = useId();
  const rejectButton = useRef<HTMLButtonElement>(null);
  const [editingRevision, setEditingRevision] = useState<number>();
  const rejected = item.events.filter(({ type, message }) =>
    Boolean(message) && (type === 'ADMIN_REJECTED' || type === 'SUPERVISOR_REJECTED'));
  const notes = submittedSupervisorNotes(item);
  const canReview = isRejectable(item) && !reviews.errorsByCompany.has(companyId);

  function closeEditor(saved?: boolean) {
    setEditingRevision(undefined);
    requestAnimationFrame(() => {
      if (!saved && rejectButton.current && !rejectButton.current.disabled) rejectButton.current.focus({ preventScroll: true });
      else reviews.focusSearch();
    });
  }

  return (
    <li className={styles.rowReview} data-admin-review-item={item.id} data-stage={item.stage}>
      <div className={adminStyles.strip} data-admin-update="employee">
        <p className={styles.message}><span className="sr-only">Employee update: </span>
          {item.temporaryEmployeeName && <strong>{reviewEmployeeName(item)}: </strong>}{item.note ?? 'No update note.'}</p>
        {item.hasPhoto ? (
          <UpdatePhoto id={item.id} label="Open employee update photo in new tab"
            readPhoto={(id, signal) => reviews.readPhoto(companyId, id, signal)} />
        ) : null}
        {canReview ? (
          <div className={adminStyles.controls}>
            <button ref={rejectButton} type="button" className={iconActionClass + ' ' + styles.reject} aria-label="Not Approve"
              title="Not Approve" aria-expanded={editingRevision !== undefined} aria-controls={editingRevision !== undefined ? editorId : undefined}
              disabled={reviews.pending} onClick={() => setEditingRevision(item.revision)}>
              <XMarkIcon aria-hidden="true" className="size-4" strokeWidth={2} />
            </button>
            <label className={adminStyles.selection}>
              <input type="checkbox" className="size-4 accent-[var(--workspace-primary)]"
                aria-label={'Select review for ' + item.title + (item.temporaryEmployeeName ? ' — ' + item.temporaryEmployeeName : '')}
                checked={reviews.selected.some(({ id }) => id === item.id)}
                disabled={reviews.pending || Boolean(reviews.selectionCompany && reviews.selectionCompany !== companyId)}
                onChange={(event) => reviews.select(companyId, item.id, event.target.checked)} />
            </label>
          </div>
        ) : null}
      </div>
      {notes.map((event: HierarchyEvent) => (
        <div key={event.id} className={adminStyles.strip} data-admin-update="supervisor">
          <p className={styles.message}><span className="sr-only">Supervisor update: </span>{event.message}</p>
          {event.hasPhoto ? <UpdatePhoto id={event.id} label="Open Supervisor update photo in new tab"
            readPhoto={(id, signal) => reviews.readEventPhoto(companyId, id, signal)} /> : null}
        </div>
      ))}
      {rejected.map((event) => (
        <div key={event.id} className={adminStyles.strip} data-admin-update="rejection">
          <p className={styles.message}><span className="sr-only">Rejection reason: </span>{event.message}</p>
        </div>
      ))}
      {editingRevision !== undefined && !reviews.errorsByCompany.has(companyId) ? (
        <AdminRejectionEditor id={editorId} item={item} initialRevision={editingRevision} pending={reviews.pending}
          onClose={closeEditor} onSave={(target, remark) => reviews.reject(companyId, target, remark)} />
      ) : null}
    </li>
  );
}

export function AdminTaskReviewEvidence({ task, reviews, fallback }: {
  task: Pick<Task, 'id' | 'companyId'>;
  reviews: Reviews;
  fallback?: ReactNode;
}) {
  const row = reviews.rowsByCompany.get(task.companyId)?.get(task.id);
  if (!row) return reviews.loading && !reviews.dataByCompany.has(task.companyId) ? null : fallback;
  return (
    <ul className={adminStyles.updates}>
      {row.items.map((item) => <AdminReviewItem key={item.id} companyId={task.companyId} item={item} reviews={reviews} />)}
      {row.submitted.map((update) => (
        <li key={update.id} className={adminStyles.strip} data-admin-update="supervisor">
          <p className={styles.message}><span className="sr-only">Supervisor update: </span>
            {update.temporaryEmployeeName && <strong>{update.temporaryEmployeeName}: </strong>}{update.message}</p>
          {update.hasPhoto && update.progressUpdateId ? (
            <UpdatePhoto id={update.progressUpdateId} label={`Open update photo for ${update.temporaryEmployeeName ?? 'Supervisor report'} in new tab`}
              readPhoto={(id, signal) => apiBlob(`/tasks/${encodeURIComponent(task.id)}/updates/${encodeURIComponent(id)}/photo`,
                { headers: { 'x-company-id': task.companyId }, signal })} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
