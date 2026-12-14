'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, apiBlob, ApiError } from '../lib/api';
import { INDIA_TIME_ZONE } from '../lib/date';
import { useLatestRequest } from '../lib/useLatestRequest';
import { taskProgressNoteLimit } from './task-progress';
import { mergeHierarchyMutation, type HierarchyMutationResult, type HierarchyRetainedTask, type HierarchyReviewItem, type TaskHierarchy } from './task-hierarchy-data';

export { employeeHierarchyByTask, employeeNeedsFreshUpdate, hierarchyStageLabel } from './task-hierarchy-data';
export type { HierarchyEvent, HierarchyMutationResult, HierarchyReport, HierarchyRetainedTask, HierarchyReviewItem, HierarchyStage, TaskHierarchy } from './task-hierarchy-data';

export const hierarchyPath = '/tasks/hierarchy';
const indiaDate = new Intl.DateTimeFormat('en-CA', { timeZone: INDIA_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

type HierarchyState = {
  scope: string; data?: TaskHierarchy; loading?: boolean; error?: string; errorStatus?: number; pending?: boolean;
};
export type ReviewTarget = Pick<HierarchyReviewItem, 'id' | 'revision'>;
export type BulkReviewTarget = ReviewTarget & { remark?: string };
type MutationPath = '/updates' | '/rejections' | '/rejections/bulk' | '/report';
type MutationBody =
  | { itemId: string; revision: number; message: string }
  | { taskId: string; message: string }
  | { itemId: string; revision: number; remark: string }
  | { items: { itemId: string; revision: number; remark?: string }[]; commonRemark?: string }
  | { localDate: string };

export const hierarchyMessageLimit = taskProgressNoteLimit;
export const hierarchyBulkLimit = 100;

function checkedMessage(value: string, emptyMessage: string) {
  const message = value.trim();
  if (!message) throw new Error(emptyMessage);
  if (message.length > hierarchyMessageLimit) throw new Error('Keep the message within 2,000 characters.');
  return message;
}

export function hierarchyRejection(item: ReviewTarget, remark: string) {
  return { itemId: item.id, revision: item.revision, remark: checkedMessage(remark, 'Enter a rejection remark.') };
}

export function hierarchyBulkRejection(items: readonly BulkReviewTarget[], commonRemark?: string) {
  if (!items.length || items.length > hierarchyBulkLimit) {
    throw new Error(`Select between 1 and ${hierarchyBulkLimit} review items.`);
  }
  const common = commonRemark === undefined ? undefined : checkedMessage(commonRemark, 'Enter a common rejection remark.');
  const targets = items.map(({ id, revision, remark }) => ({
    itemId: id,
    revision,
    ...(common === undefined ? { remark: checkedMessage(remark ?? '', 'Enter a rejection remark for each review item.') } : {}),
  })).sort((a, b) => a.itemId.localeCompare(b.itemId));
  return { items: targets, ...(common === undefined ? {} : { commonRemark: common }) };
}

function wasCancelled(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function useTaskHierarchy(companyId?: string, sessionScope?: string) {
  const scope = companyId && sessionScope ? JSON.stringify([companyId, sessionScope]) : undefined;
  const [state, setState] = useState<HierarchyState>();
  const current = state?.scope === scope ? state : undefined;
  const [localDate, setLocalDate] = useState(() => indiaDate.format(new Date()));
  const reads = useLatestRequest();
  const writes = useLatestRequest();
  const pending = useRef<AbortSignal | undefined>(undefined);
  const retries = useRef(new Map<string, string>());
  const photoKeys = useRef(new WeakMap<File, string>());

  const refresh = useCallback(async () => {
    if (!scope || !companyId) return;
    const request = reads.begin();
    setLocalDate(indiaDate.format(new Date()));
    setState((previous) => ({ ...(previous?.scope === scope ? previous : undefined), scope, loading: true, error: undefined }));
    try {
      const data = await api<TaskHierarchy>(hierarchyPath, { headers: { 'x-company-id': companyId }, signal: request.signal });
      if (!request.isCurrent()) return;
      setState((previous) => ({ ...(previous?.scope === scope ? previous : undefined), scope, data, loading: false, errorStatus: undefined }));
      return data;
    } catch (failure) {
      if (!request.isCurrent()) return;
      const error = wasCancelled(failure) ? undefined
        : failure instanceof ApiError ? failure.message : 'Could not load task reviews.';
      const errorStatus = failure instanceof ApiError ? failure.status : undefined;
      setState((previous) => ({
        ...(previous?.scope === scope ? previous : undefined),
        ...(errorStatus === 401 || errorStatus === 403 ? { data: undefined } : {}),
        scope, loading: false, error, errorStatus,
      }));
    }
  }, [companyId, reads, scope]);

  useEffect(() => {
    if (!scope) return;
    const scopedRetries = retries.current;
    let timer = window.setTimeout(synchronize, 0);
    const onVisibility = () => { if (!document.hidden) synchronize(); };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) synchronize(); };

    function synchronize() {
      window.clearTimeout(timer);
      const now = new Date();
      const start = Date.parse(`${indiaDate.format(now)}T00:00:00+05:30`);
      timer = window.setTimeout(synchronize, Math.max(1, start + 86_400_000 - now.getTime()));
      void refresh();
    }

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      reads.cancel();
      writes.cancel();
      scopedRetries.clear();
    };
  }, [reads, refresh, scope, writes]);

  async function mutate(path: MutationPath, body: MutationBody, { cycle, photo }: { cycle?: string; photo?: File } = {}) {
    if (!scope || !companyId || (pending.current && !pending.current.aborted)) return;
    let photoKey = photo && photoKeys.current.get(photo);
    if (photo && !photoKey) {
      photoKey = crypto.randomUUID();
      photoKeys.current.set(photo, photoKey);
    }
    const signature = JSON.stringify([scope, path, body, cycle, photoKey]);
    const requestKey = retries.current.get(signature) ?? crypto.randomUUID();
    retries.current.set(signature, requestKey);
    const fields = { ...body, requestKey };
    const form = photo ? new FormData() : undefined;
    if (form && photo) {
      for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
      form.set('photo', photo);
    }
    const request = writes.begin();
    pending.current = request.signal;
    reads.cancel();
    setState((previous) => ({ ...(previous?.scope === scope ? previous : undefined), scope, pending: true, loading: false }));
    try {
      const change = await api<HierarchyMutationResult>(hierarchyPath + path, {
        method: 'POST', headers: { 'x-company-id': companyId },
        body: form ?? JSON.stringify(fields), signal: request.signal,
      });
      if (!request.isCurrent()) return;
      retries.current.delete(signature);
      const today = indiaDate.format(new Date());
      setState((previous) => previous?.scope === scope && previous.data
        ? { ...previous, data: mergeHierarchyMutation(previous.data, change, today) } : previous);
      await refresh();
      if (request.isCurrent()) return change;
    } catch (failure) {
      if (!request.isCurrent() || wasCancelled(failure)) return;
      if (failure instanceof ApiError && failure.status >= 400 && failure.status < 500) {
        retries.current.delete(signature);
        if (failure.status === 403 || failure.status === 404 || failure.status === 409) await refresh();
      }
      if (request.isCurrent()) throw failure;
    } finally {
      if (pending.current === request.signal) pending.current = undefined;
      if (request.isCurrent()) setState((previous) => previous?.scope === scope ? { ...previous, pending: false } : previous);
    }
  }

  const readAttachment = useCallback((kind: 'items' | 'events', id: string, signal: AbortSignal) => {
    if (!scope || !companyId) return Promise.reject(new DOMException('The selected company changed.', 'AbortError'));
    return apiBlob(`${hierarchyPath}/${kind}/${encodeURIComponent(id)}/photo`, {
      headers: { 'x-company-id': companyId }, signal,
    });
  }, [companyId, scope]);
  const readPhoto = useCallback((itemId: string, signal: AbortSignal) => readAttachment('items', itemId, signal), [readAttachment]);
  const readEventPhoto = useCallback((eventId: string, signal: AbortSignal) => readAttachment('events', eventId, signal), [readAttachment]);

  return {
    data: current?.data,
    localDate,
    loading: Boolean(scope && (current?.loading ?? !current?.data)),
    error: current?.error,
    errorStatus: current?.errorStatus,
    pending: current?.pending ?? false,
    refresh,
    readPhoto,
    readEventPhoto,
    async addItemUpdate(item: ReviewTarget, message: string, photo?: File) {
      return mutate('/updates', { itemId: item.id, revision: item.revision, message: checkedMessage(message, 'Enter an update.') }, { photo });
    },
    async addRetainedUpdate(task: Pick<HierarchyRetainedTask, 'taskId' | 'assignmentId'>, message: string) {
      return mutate('/updates', { taskId: task.taskId, message: checkedMessage(message, 'Enter an update.') }, { cycle: `${localDate}:${task.assignmentId}` });
    },
    async reject(item: ReviewTarget, remark: string) {
      return mutate('/rejections', hierarchyRejection(item, remark));
    },
    async rejectBulk(items: readonly BulkReviewTarget[], commonRemark?: string) {
      return mutate('/rejections/bulk', hierarchyBulkRejection(items, commonRemark));
    },
    submitReport(date: string, previousSubmission?: string) {
      return mutate('/report', { localDate: date }, { cycle: previousSubmission });
    },
  };
}
