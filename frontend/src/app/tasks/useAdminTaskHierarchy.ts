'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api, apiBlob, ApiError } from '../lib/api';
import { getServerSessionSnapshot, getSessionIdentity, getSessionSnapshot, subscribeSession } from '../lib/auth';
import { INDIA_TIME_ZONE } from '../lib/date';
import { createRequestSequence } from '../lib/request-sequence';
import { useLatestRequest } from '../lib/useLatestRequest';
import { hierarchyBulkRejection, hierarchyPath, hierarchyRejection, type BulkReviewTarget, type ReviewTarget } from './task-hierarchy';
import { mergeHierarchyMutation, type HierarchyMutationResult, type TaskHierarchy } from './task-hierarchy-data';

type CompanyResult = { data?: TaskHierarchy; error?: string };
type AdminHierarchyState = {
  scope: string;
  companies: ReadonlyMap<string, CompanyResult>;
  loading: boolean;
  pending: boolean;
};
type AdminHierarchyScope = {
  key: string;
  controller: AbortController;
  reads: Map<string, ReturnType<typeof createRequestSequence>>;
  retries: Map<string, string>;
  writingCompany?: string;
};
type RejectionBody = ReturnType<typeof hierarchyRejection> | ReturnType<typeof hierarchyBulkRejection>;

const readConcurrency = 4;
const indiaDate = new Intl.DateTimeFormat('en-CA', { timeZone: INDIA_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

function companyHeaders(companyId: string) {
  return { 'x-company-id': companyId };
}

function accessDenied(failure: unknown) {
  return failure instanceof ApiError && (failure.status === 401 || failure.status === 403);
}

function reviewError(failure: unknown) {
  return failure instanceof ApiError ? failure.message : 'Could not load task reviews.';
}

function scopeChanged() {
  return new DOMException('The selected company changed.', 'AbortError');
}

export function useAdminTaskHierarchy(companyIds: readonly string[], viewerId?: string) {
  const { revision: sessionRevision } = useSyncExternalStore(subscribeSession, getSessionSnapshot, getServerSessionSnapshot);
  const companyKey = JSON.stringify([...new Set(companyIds)].sort());
  const companies = useMemo(() => JSON.parse(companyKey) as string[], [companyKey]);
  const scope = viewerId && companies.length ? JSON.stringify([viewerId, sessionRevision, companyKey]) : undefined;
  const [state, setState] = useState<AdminHierarchyState>();
  const current = state?.scope === scope ? state : undefined;
  const active = useRef<AdminHierarchyScope>(undefined);
  const refreshRequests = useLatestRequest();

  useLayoutEffect(() => {
    if (!scope) return;
    const workspace: AdminHierarchyScope = { key: scope, controller: new AbortController(), reads: new Map(), retries: new Map() };
    active.current = workspace;
    return () => {
      active.current = undefined;
      workspace.controller.abort();
      workspace.reads.forEach((requests) => requests.cancel());
    };
  }, [scope]);

  const update = useCallback((workspace: AdminHierarchyScope, change: (state: AdminHierarchyState) => AdminHierarchyState) => {
    if (active.current !== workspace) return;
    setState((previous) => change(previous?.scope === workspace.key ? previous : {
      scope: workspace.key, companies: new Map(), loading: false, pending: false,
    }));
  }, []);

  const updateCompany = useCallback((workspace: AdminHierarchyScope, companyId: string, change: (state?: CompanyResult) => CompanyResult) => {
    update(workspace, (previous) => {
      const results = new Map(previous.companies);
      results.set(companyId, change(results.get(companyId)));
      return { ...previous, companies: results };
    });
  }, [update]);

  const readCompany = useCallback(async (workspace: AdminHierarchyScope, companyId: string, refreshSignal?: AbortSignal) => {
    let requests = workspace.reads.get(companyId);
    if (!requests) {
      requests = createRequestSequence(getSessionIdentity);
      workspace.reads.set(companyId, requests);
    }
    const request = requests.begin();
    const signals = [request.signal, workspace.controller.signal];
    if (refreshSignal) signals.push(refreshSignal);
    const signal = AbortSignal.any(signals);
    try {
      const data = await api<TaskHierarchy>(hierarchyPath, { headers: companyHeaders(companyId), signal });
      if (request.isCurrent() && !signal.aborted) updateCompany(workspace, companyId, () => ({ data }));
    } catch (failure) {
      if (!request.isCurrent() || signal.aborted || (failure instanceof DOMException && failure.name === 'AbortError')) return;
      updateCompany(workspace, companyId, (previous) => ({
        data: accessDenied(failure) ? undefined : previous?.data,
        error: reviewError(failure),
      }));
    }
  }, [updateCompany]);

  const refresh = useCallback(async () => {
    const workspace = active.current;
    if (!workspace || workspace.key !== scope) return;
    const request = refreshRequests.begin();
    update(workspace, (previous) => ({ ...previous, loading: true }));
    for (let offset = 0; offset < companies.length && request.isCurrent() && !workspace.controller.signal.aborted; offset += readConcurrency) {
      await Promise.all(companies.slice(offset, offset + readConcurrency)
        .filter((companyId) => companyId !== workspace.writingCompany)
        .map((companyId) => readCompany(workspace, companyId, request.signal)));
    }
    if (request.isCurrent()) update(workspace, (previous) => ({ ...previous, loading: false }));
  }, [companies, readCompany, refreshRequests, scope, update]);

  useEffect(() => {
    if (!scope) return;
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
      refreshRequests.cancel();
    };
  }, [refresh, refreshRequests, scope]);

  const readAttachment = useCallback(async (kind: 'items' | 'events', companyId: string, id: string, signal: AbortSignal) => {
    const workspace = active.current;
    if (!workspace || workspace.key !== scope || !companies.includes(companyId)) throw scopeChanged();
    return apiBlob(`${hierarchyPath}/${kind}/${encodeURIComponent(id)}/photo`, {
      headers: companyHeaders(companyId), signal: AbortSignal.any([signal, workspace.controller.signal]),
    });
  }, [companies, scope]);

  const readPhoto = useCallback((companyId: string, itemId: string, signal: AbortSignal) => readAttachment('items', companyId, itemId, signal), [readAttachment]);
  const readEventPhoto = useCallback((companyId: string, eventId: string, signal: AbortSignal) => readAttachment('events', companyId, eventId, signal), [readAttachment]);

  async function mutate(companyId: string, path: '/rejections' | '/rejections/bulk', body: RejectionBody) {
    const workspace = active.current;
    if (!workspace || workspace.key !== scope || !companies.includes(companyId) || workspace.writingCompany) return;
    const signature = JSON.stringify([companyId, path, body]);
    const requestKey = workspace.retries.get(signature) ?? crypto.randomUUID();
    workspace.retries.set(signature, requestKey);
    workspace.writingCompany = companyId;
    workspace.reads.get(companyId)?.cancel();
    update(workspace, (previous) => ({ ...previous, pending: true }));
    try {
      const change = await api<HierarchyMutationResult>(hierarchyPath + path, {
        method: 'POST', headers: companyHeaders(companyId),
        body: JSON.stringify({ ...body, requestKey }), signal: workspace.controller.signal,
      });
      if (active.current !== workspace) return;
      workspace.retries.delete(signature);
      updateCompany(workspace, companyId, (previous) => ({
        data: previous?.data && { ...previous.data, ...mergeHierarchyMutation(previous.data, change, indiaDate.format(new Date())) },
      }));
      await readCompany(workspace, companyId);
      if (active.current === workspace) return change;
    } catch (failure) {
      if (active.current !== workspace || (failure instanceof DOMException && failure.name === 'AbortError')) return;
      if (failure instanceof ApiError && failure.status >= 400 && failure.status < 500) {
        workspace.retries.delete(signature);
        if (failure.status === 401) updateCompany(workspace, companyId, () => ({ error: reviewError(failure) }));
        if (failure.status === 403 || failure.status === 404 || failure.status === 409) await readCompany(workspace, companyId);
      }
      if (active.current === workspace) throw failure;
    } finally {
      workspace.writingCompany = undefined;
      update(workspace, (previous) => ({ ...previous, pending: false }));
    }
  }

  const { dataByCompany, errorsByCompany } = useMemo(() => {
    const dataByCompany = new Map<string, TaskHierarchy>();
    const errorsByCompany = new Map<string, string>();
    for (const [companyId, { data, error }] of current?.companies ?? []) {
      if (data) dataByCompany.set(companyId, data);
      if (error) errorsByCompany.set(companyId, error);
    }
    return { dataByCompany, errorsByCompany };
  }, [current?.companies]);

  return {
    dataByCompany: dataByCompany as ReadonlyMap<string, TaskHierarchy>,
    errorsByCompany: errorsByCompany as ReadonlyMap<string, string>,
    loading: Boolean(scope && (current?.loading ?? true)),
    pending: current?.pending ?? false,
    refresh,
    readPhoto,
    readEventPhoto,
    async reject(companyId: string, item: ReviewTarget, remark: string) {
      return mutate(companyId, '/rejections', hierarchyRejection(item, remark));
    },
    async rejectBulk(companyId: string, items: readonly BulkReviewTarget[], commonRemark?: string) {
      return mutate(companyId, '/rejections/bulk', hierarchyBulkRejection(items, commonRemark));
    },
  };
}
