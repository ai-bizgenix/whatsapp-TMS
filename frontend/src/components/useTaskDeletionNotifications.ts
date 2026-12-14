'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiError } from '../app/lib/api';
import { getServerSessionSnapshot, getSessionSnapshot, subscribeSession } from '../app/lib/auth';
import { useLatestRequest } from '../app/lib/useLatestRequest';

type TaskDeletionNotice = {
  id: string;
  companyId: string;
  taskTitle: string;
  actorRole: 'ADMIN' | 'SUPERVISOR';
  createdAt: string;
};
type DeletionInbox = { unread: number; previews: TaskDeletionNotice[] };
type InboxState = {
  scope: string;
  data?: DeletionInbox;
  error?: string;
  marking?: string;
};

const path = '/task-deletion-notifications';

export function useTaskDeletionNotifications(recipient: boolean, open: boolean) {
  const { revision } = useSyncExternalStore(subscribeSession, getSessionSnapshot, getServerSessionSnapshot);
  const scope = recipient ? revision : undefined;
  const [state, setState] = useState<InboxState>();
  const current = state?.scope === scope ? state : undefined;
  const pending = useRef<AbortSignal>(undefined);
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
      const data = await api<DeletionInbox>(path, { signal: request.signal });
      if (!request.isCurrent()) return;
      if (!Number.isSafeInteger(data?.unread) || data.unread < 0 || !Array.isArray(data.previews)) {
        update((previous) => ({ ...previous, error: 'Could not refresh task deletion notifications.' }));
        return;
      }
      update((previous) => ({ ...previous, data, error: undefined }));
    } catch (error) {
      if (!request.isCurrent() || (error instanceof DOMException && error.name === 'AbortError')) return;
      if (error instanceof ApiError && error.status === 404) {
        update((previous) => ({ ...previous, data: undefined, error: undefined }));
        return;
      }
      const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);
      update((previous) => ({
        ...previous, data: denied ? undefined : previous.data,
        error: 'Could not refresh task deletion notifications.',
      }));
    }
  }, [reads, scope, update]);

  useEffect(() => {
    if (scope === undefined) return;
    void refresh();
    const interval = window.setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      reads.cancel();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [open, reads, refresh, scope]);

  useEffect(() => () => writes.cancel(), [scope, writes]);

  async function markRead(notice: TaskDeletionNotice) {
    if (scope === undefined || (pending.current && !pending.current.aborted)) return false;
    const request = writes.begin();
    pending.current = request.signal;
    reads.cancel();
    update((previous) => ({ ...previous, marking: notice.id, error: undefined }));
    let marked = false;
    try {
      await api(`${path}/${encodeURIComponent(notice.id)}/read`, {
        method: 'PATCH', headers: { 'x-company-id': notice.companyId }, signal: request.signal,
      });
      if (!request.isCurrent()) return false;
      marked = true;
      update((previous) => ({
        ...previous,
        data: previous.data && {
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
