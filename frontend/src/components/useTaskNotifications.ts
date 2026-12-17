'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiError } from '../app/lib/api';
import { getServerSessionSnapshot, getSessionSnapshot, subscribeSession } from '../app/lib/auth';
import { useLatestRequest } from '../app/lib/useLatestRequest';
import { readTaskInbox, type TaskNotice, type TaskNoticeKind } from './task-notification-inbox';

type InboxState = {
  scope: string;
  data?: ReturnType<typeof readTaskInbox>;
  error?: string;
  marking?: string;
};

export function useTaskNotifications(kind: TaskNoticeKind, recipient: boolean, open: boolean) {
  const path = `/task-${kind}-notifications`;
  const refreshError = {
    deletion: 'Could not refresh task deletion notifications.',
    reporting: 'Could not load report notifications.',
    reschedule: 'Could not load reschedule notifications.',
    assignment: 'Could not load task assignment notifications.',
  }[kind];
  const { revision, user } = useSyncExternalStore(subscribeSession, getSessionSnapshot, getServerSessionSnapshot);
  const role = user?.roles[0];
  const companyId = kind === 'reporting' ? user?.companyId : undefined;
  const scope = recipient ? revision : undefined;
  const [state, setState] = useState<InboxState>();
  const current = state?.scope === scope ? state : undefined;
  const pending = useRef<AbortSignal>(undefined);
  const latestChange = useRef<{ scope: string; id: string | null }>(undefined);
  const reads = useLatestRequest();
  const writes = useLatestRequest();

  const update = useCallback((change: (previous: InboxState) => InboxState) => {
    if (scope === undefined) return;
    setState((previous) => change(previous?.scope === scope ? previous : { scope }));
  }, [scope]);

  const refresh = useCallback(async () => {
    if (scope === undefined || document.visibilityState === 'hidden' || (pending.current && !pending.current.aborted)) return;
    const request = reads.begin();
    try {
      const body = await api<unknown>(path, {
        headers: companyId ? { 'x-company-id': companyId } : undefined,
        signal: request.signal,
      });
      if (!request.isCurrent()) return;
      const data = readTaskInbox(kind, body, role);
      if (!data) {
        update((previous) => ({ ...previous, error: refreshError }));
        return;
      }
      if (data.latestChangeId !== undefined) {
        const prior = latestChange.current?.scope === scope ? latestChange.current.id : null;
        latestChange.current = { scope, id: data.latestChangeId };
        if (prior !== data.latestChangeId) window.dispatchEvent(new Event(`tms:task-${kind}-changed`));
      }
      update((previous) => ({ ...previous, data, error: undefined }));
    } catch (error) {
      if (!request.isCurrent() || (error instanceof DOMException && error.name === 'AbortError')) return;
      if (kind !== 'reschedule' && error instanceof ApiError && error.status === 404) {
        update((previous) => ({ ...previous, data: undefined, error: undefined }));
        return;
      }
      const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);
      update((previous) => ({
        ...previous, data: denied ? undefined : previous.data,
        error: refreshError,
      }));
    }
  }, [companyId, kind, path, reads, refreshError, role, scope, update]);

  useEffect(() => {
    if (scope === undefined) return;
    void refresh();
    const interval = window.setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    if (kind !== 'deletion') window.addEventListener('focus', refresh);
    if (kind === 'reschedule') window.addEventListener('tms:task-reschedule-mutated', refresh);
    return () => {
      reads.cancel();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      if (kind !== 'deletion') window.removeEventListener('focus', refresh);
      if (kind === 'reschedule') window.removeEventListener('tms:task-reschedule-mutated', refresh);
    };
  }, [kind, open, reads, refresh, scope]);

  useEffect(() => () => writes.cancel(), [scope, writes]);

  async function markRead(notice: TaskNotice) {
    if (scope === undefined || (pending.current && !pending.current.aborted)) return false;
    const request = writes.begin();
    pending.current = request.signal;
    reads.cancel();
    update((previous) => ({ ...previous, marking: notice.id, error: undefined }));
    let marked = false;
    try {
      const ack = await api<{ id?: string }>(`${path}/${encodeURIComponent(notice.id)}/read`, {
        method: 'PATCH', headers: { 'x-company-id': notice.companyId }, signal: request.signal,
      });
      if (!request.isCurrent()) return false;
      if ((kind === 'reschedule' || kind === 'assignment') && ack?.id !== notice.id) {
        update((previous) => ({ ...previous, error: 'Could not confirm this notification was marked as read.' }));
        return false;
      }
      marked = true;
      update((previous) => ({
        ...previous,
        data: previous.data && {
          ...previous.data,
          unread: Math.max(0, previous.data.unread - 1),
          previews: previous.data.previews.filter(({ id }) => id !== notice.id),
        },
      }));
      return true;
    } catch (error) {
      if (!request.isCurrent() || (error instanceof DOMException && error.name === 'AbortError')) return false;
      update((previous) => ({ ...previous, error: 'Could not mark this notification as read.' }));
      return false;
    } finally {
      if (pending.current === request.signal) pending.current = undefined;
      if (request.isCurrent()) {
        update((previous) => ({ ...previous, marking: undefined }));
        if (marked) void refresh();
      }
    }
  }

  return { data: current?.data, error: current?.error, marking: current?.marking, markRead };
}
