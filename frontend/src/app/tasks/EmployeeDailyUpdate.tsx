import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { api, ApiError } from '../lib/api';
import { useLatestRequest } from '../lib/useLatestRequest';

const dailyUpdatePath = '/tasks/daily-update';
const successMessage = 'Your updates are auto saved. Thank you!';
const maximumTimeoutMs = 2_147_483_647;

export type EmployeeLatestUpdate = {
  taskId: string;
  updateId: string;
  note: string | null;
  status: 'PROGRESS' | 'COMPLETED';
  recordedAt: string;
  hasPhoto: boolean;
  photoWebViewLink: string | null;
};

export type EmployeeDailySummary = {
  localDate: string;
  nextRolloverAt: string;
  status: 'NOT_SUBMITTED' | 'SUBMITTED';
  eligibleTaskCount: number;
  updatedTaskCount: number;
  pendingTaskCount: number;
  canSubmit: boolean;
  reworkTaskIds?: string[];
  lateForwardedTaskIds?: string[];
  receipt: {
    localDate: string;
    submittedAt: string;
    eligibleTaskCount: number;
    updatedTaskCount: number;
    eligibleTaskIds: string[];
  } | null;
  latestUpdates: EmployeeLatestUpdate[];
  latestReportingUpdates?: (EmployeeLatestUpdate & { assignmentId: string })[];
  editableReportingAssignmentIds?: string[];
};

type DailyState = {
  summary?: EmployeeDailySummary;
  loading?: boolean;
  submitting?: boolean;
  loadError?: string;
  submitError?: string;
  noticeDate?: string;
};

export function useEmployeeDailyUpdate(companyId?: string, sessionScope?: string) {
  const scope = companyId && sessionScope ? JSON.stringify([companyId, sessionScope]) : undefined;
  const [result, setResult] = useState<(DailyState & { scope: string })>();
  const current = result?.scope === scope ? result : undefined;
  const summary = current?.summary;
  const reads = useLatestRequest();
  const submissions = useLatestRequest();
  const pendingSubmission = useRef<AbortSignal | undefined>(undefined);

  const apply = useCallback((patch: DailyState) => {
    if (!scope) return;
    setResult((previous) => ({ ...(previous?.scope === scope ? previous : undefined), ...patch, scope }));
  }, [scope]);

  const refresh = useCallback(async () => {
    if (!scope || !companyId) return;
    const request = reads.begin();
    apply({ loading: true, loadError: undefined });
    try {
      const fresh = await api<EmployeeDailySummary>(dailyUpdatePath, {
        headers: { 'x-company-id': companyId },
        signal: request.signal,
      });
      if (!request.isCurrent()) return;
      setResult((previous) => {
        const existing = previous?.scope === scope ? previous : undefined;
        return {
          ...existing,
          scope,
          summary: fresh,
          loading: false,
          submitError: existing?.summary?.localDate === fresh.localDate &&
            (fresh.status === 'NOT_SUBMITTED' || fresh.reworkTaskIds?.length || fresh.lateForwardedTaskIds?.length || fresh.editableReportingAssignmentIds?.length)
            ? existing.submitError : undefined,
        };
      });
      return fresh;
    } catch (failure) {
      if (!request.isCurrent()) return;
      const loadError = failure instanceof DOMException && failure.name === 'AbortError'
        ? undefined
        : failure instanceof ApiError ? failure.message : 'Could not load today’s updates.';
      apply({ loadError, loading: false });
    }
  }, [apply, companyId, reads, scope]);

  useEffect(() => {
    if (!scope) return;
    const initial = window.setTimeout(() => void refresh(), 0);
    const revisit = (event: PageTransitionEvent) => { if (event.persisted) void refresh(); };
    const show = () => { if (!document.hidden) void refresh(); };
    window.addEventListener('pageshow', revisit);
    document.addEventListener('visibilitychange', show);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener('pageshow', revisit);
      document.removeEventListener('visibilitychange', show);
      reads.cancel();
      submissions.cancel();
    };
  }, [reads, refresh, scope, submissions]);

  const rolloverAt = summary?.nextRolloverAt;
  useEffect(() => {
    if (!rolloverAt) return;
    const boundary = Date.parse(rolloverAt);
    if (!Number.isFinite(boundary)) return;
    const delay = Math.min(maximumTimeoutMs, Math.max(0, boundary - Date.now()));
    let stopped = false;
    let timer = window.setTimeout(refreshAfterRollover, delay);

    async function refreshAfterRollover() {
      const fresh = await refresh();
      if (!stopped && (!fresh || fresh.nextRolloverAt === rolloverAt)) {
        timer = window.setTimeout(refreshAfterRollover, 60_000);
      }
    }

    return () => { stopped = true; window.clearTimeout(timer); };
  }, [refresh, rolloverAt]);

  async function submit() {
    if (!scope || !companyId || !summary?.canSubmit || current?.loading || current?.loadError ||
        (pendingSubmission.current && !pendingSubmission.current.aborted)) return;
    const { localDate } = summary;
    const submittingAfterReceipt = summary.status === 'SUBMITTED';
    const request = submissions.begin();
    pendingSubmission.current = request.signal;
    reads.cancel();
    apply({ submitting: true, submitError: undefined, loading: false });
    try {
      const submitted = await api<EmployeeDailySummary>(dailyUpdatePath + '/submit', {
        method: 'POST',
        headers: { 'x-company-id': companyId },
        body: JSON.stringify({ localDate }),
        signal: request.signal,
      });
      if (!request.isCurrent()) return;
      apply({ summary: submitted, noticeDate: submitted.localDate });
      await refresh();
      return request.isCurrent();
    } catch (failure) {
      if (!request.isCurrent()) return;
      if (failure instanceof ApiError && failure.status === 409) {
        const fresh = await refresh();
        if (!request.isCurrent()) return;
        if (!submittingAfterReceipt && fresh?.status === 'SUBMITTED' && fresh.localDate === localDate) {
          apply({ noticeDate: localDate });
          return true;
        }
        apply({ submitError: failure.message });
      } else if (!(failure instanceof DOMException && failure.name === 'AbortError')) {
        apply({ submitError: failure instanceof ApiError ? failure.message : 'Could not submit today’s updates. Try again.' });
      }
    } finally {
      if (pendingSubmission.current === request.signal) pendingSubmission.current = undefined;
      if (request.isCurrent()) apply({ submitting: false });
    }
  }

  return {
    summary,
    refresh,
    submit,
    loading: Boolean(scope && (current?.loading ?? (!summary && !current?.loadError))),
    submitting: current?.submitting ?? false,
    loadError: current?.loadError,
    submitError: current?.submitError,
    notice: summary?.status === 'SUBMITTED' && current?.noticeDate === summary.localDate &&
      !summary.reworkTaskIds?.length && !summary.lateForwardedTaskIds?.length && !summary.editableReportingAssignmentIds?.length
      ? successMessage : undefined,
  };
}

type DailyControls = ReturnType<typeof useEmployeeDailyUpdate>;

export function EmployeeDailyUpdate({ controls, onSubmitted }: { controls: DailyControls; onSubmitted: () => void }) {
  const { summary, loading, submitting, loadError, submit } = controls;

  async function submitToday() {
    if (await submit()) onSubmitted();
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span role="status" aria-busy={loading} className="whitespace-nowrap text-xs font-semibold">
        Updated Today: {summary ? `${summary.updatedTaskCount}/${summary.eligibleTaskCount}` : '—'}
      </span>
      {summary?.status === 'SUBMITTED' ? <span className="text-xs text-[var(--muted)]">Submitted</span> : null}
      <button type="button" className="workspace-primary workspace-compact-action max-md:ms-auto" aria-busy={submitting}
        style={{ borderRadius: '60%', borderBlock: '0.25rem solid transparent', backgroundClip: 'padding-box' }}
        disabled={!summary?.canSubmit || submitting || loading || Boolean(loadError)} onClick={() => void submitToday()}>
        {submitting ? <ArrowPathIcon aria-hidden="true" className="size-4 motion-safe:animate-spin" /> : null}
        Submit
      </button>
    </div>
  );
}

export function EmployeeDailyUpdateFeedback({ controls }: { controls: DailyControls }) {
  const { notice, loadError, submitError, loading, refresh } = controls;
  return (
    <>
      {notice ? <p role="status" className="px-3 pt-2 text-sm font-semibold text-[var(--workspace-primary)] sm:px-4">{notice}</p> : null}
      {loadError || submitError ? (
        <div className="flex flex-wrap items-center gap-x-3 px-3 pt-2 sm:px-4">
          <p role="alert" className="text-sm text-[var(--danger)]">{loadError || submitError}</p>
          {loadError ? (
            <button type="button" className="overview-outline-action workspace-compact-action" disabled={loading}
              onClick={() => void refresh()}>Retry daily updates</button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
