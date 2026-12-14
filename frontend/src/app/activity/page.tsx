'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { DashboardSidebar, DashboardTopbar } from '../../components/DashboardShell';
import { CompanyPicker } from '../../components/CompanyPicker';
import { WorkspaceLoading } from '../../components/WorkspaceLoading';
import { PaginationBar } from '../../components/PaginationBar';
import { useCurrentUser } from '../../components/SessionBoundary';
import { WorkspaceIcon } from '../../components/WorkspaceIcon';
import type { NotificationLog, PaginatedResponse, SectionKey } from '../dashboard/types';
import { api, getToken, isAuthenticationFailure } from '../lib/api';
import { CompanyDataUnavailable, useCompanies } from '../companies/company-workspace';
import { clearAuth } from '../lib/auth';
import { formatDateTimeInIndia } from '../lib/date';
import { formatRoleNames } from '../lib/roles.mjs';
import { useLatestRequest } from '../lib/useLatestRequest';
import { getWorkspaceNavItems, routeSection } from '../lib/workspace';

type ActivityPageQuery = { page: number; perPage: number };
type ActivityResult = { query: ActivityPageQuery } & (
  | { data: PaginatedResponse<NotificationLog>; error?: never }
  | { data?: never; error: string }
);

function ActivityEntry({ log }: { log: NotificationLog }) {
  // Older logs can be plain text. Only surface fields with explicit labels.
  const lines = log.message.split(/\r?\n/).map((line) => line.trim());
  function readField(label: string) {
    const line = lines.find((value) => value.toLowerCase().startsWith(label));
    return line?.slice(label.length).trim();
  }

  const task = readField('task:');
  const assignees = readField('assigned:');
  const recipients = readField('sent to:');
  const roles = formatRoleNames(log.recipientRoles);
  const fields = [
    { label: 'Task', value: task },
    { label: 'Assigned to', value: assignees },
    { label: 'Recipients', value: recipients },
    { label: 'Recipient roles', value: roles },
  ].filter(({ value }) => Boolean(value));

  const messageClass =
    'text-sm leading-relaxed whitespace-pre-wrap text-[var(--muted)] [overflow-wrap:anywhere]';

  return (
    <li className="px-4 py-4 sm:px-5">
      <article className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 lg:grid-cols-[auto_minmax(0,1fr)_auto]">
        <span className="overview-metric-icon row-span-2 lg:row-span-1" data-emphasized="true">
          <WorkspaceIcon name="arrow-up-right" className="size-[18px]" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h3 className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
              {log.category.toLowerCase().replaceAll('_', ' ')} ·{' '}
              {log.direction === 'INBOUND' ? 'Inbound' : 'Outbound'}
            </h3>
            <span
              className={`rounded-md border border-[var(--line)] px-2 py-0.5 text-xs font-semibold ${
                log.status === 'SENT'
                  ? 'bg-[var(--workspace-accent-soft)] text-[var(--workspace-primary)]'
                  : 'bg-[var(--workspace-field-bg)] text-[var(--danger)]'
              }`}
            >
              {log.status === 'SENT'
                ? 'Sent'
                : log.status === 'FAILED'
                  ? 'Failed'
                  : log.state.toLowerCase().replaceAll('_', ' ')}
            </span>
          </div>
        </div>
        <div className="col-start-2 mt-1 text-xs leading-5 text-[var(--muted)] tabular-nums lg:col-start-3 lg:row-start-1 lg:mt-0 lg:text-right">
          {log.createdAt && Number.isFinite(Date.parse(log.createdAt)) ? (
            <time dateTime={log.createdAt}>{formatDateTimeInIndia(log.createdAt)} IST</time>
          ) : (
            'Timestamp unavailable'
          )}
        </div>
        <div className="col-start-2 mt-2 min-w-0 lg:col-end-4">
          {fields.length > 0 && (
            <dl className="grid gap-x-5 gap-y-2 sm:grid-cols-2">
              {fields.map(({ label, value }) => (
                <div key={label} className="min-w-0">
                  <dt className="text-xs text-[var(--muted)]">{label}</dt>
                  <dd className="text-sm font-medium [overflow-wrap:anywhere]">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {log.message &&
            (task || assignees || recipients ? (
              <details className="mt-1">
                <summary className="w-fit cursor-pointer rounded-md py-2 text-sm font-medium text-[var(--workspace-primary)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--workspace-focus)]">
                  Log details
                </summary>
                <p className={`rounded-lg bg-[var(--workspace-field-bg)] p-3 ${messageClass}`}>
                  {log.message.toLowerCase().replaceAll('_', ' ')}
                </p>
              </details>
            ) : (
              <p className={fields.length ? `mt-2 ${messageClass}` : messageClass}>{log.message}</p>
            ))}
        </div>
      </article>
    </li>
  );
}

export default function ActivityPage() {
  const router = useRouter();
  const me = useCurrentUser();
  const { canLoadCompanyData } = useCompanies();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [query, setQuery] = useState<ActivityPageQuery>({ page: 1, perPage: 25 });
  const [result, setResult] = useState<ActivityResult | null>(null);
  const pageRequests = useLatestRequest();

  const loadData = useCallback(() => {
    if (!canLoadCompanyData) return;
    const request = pageRequests.begin();
    void api<PaginatedResponse<NotificationLog>>(
      `/reports/notification-logs?page=${query.page}&perPage=${query.perPage}`,
      { signal: request.signal },
    ).then(
      (data) => {
        if (!request.isCurrent()) return;
        const lastPage = Math.max(1, Math.ceil(data.total / query.perPage));
        if (query.page > lastPage) {
          setQuery({ ...query, page: lastPage });
          return;
        }
        setResult({ query, data });
      },
      (loadError: unknown) => {
        if (!request.isCurrent()) return;
        setResult({
          query,
          error:
            loadError instanceof Error ? loadError.message : 'Unable to load WhatsApp activity.',
        });
        if (isAuthenticationFailure(loadError)) {
          clearAuth();
          router.replace('/auth/login');
        }
      },
    );
    return request.cancel;
  }, [canLoadCompanyData, pageRequests, query, router]);

  useEffect(() => {
    if (!getToken()) {
      router.replace('/auth/login');
      return;
    }
    return loadData();
  }, [loadData, router]);

  function handleSection(section: SectionKey) {
    setSidebarOpen(false);
    routeSection(router, section);
  }

  const currentResult = result?.query === query ? result : null;
  const logs = currentResult?.data?.items.filter((item) => item.channel === 'WHATSAPP') ?? [];
  const totalLogs = result?.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalLogs / query.perPage));

  return (
    <main className="workspace-shell min-h-dvh lg:flex">
      <DashboardSidebar
        activeSection="activity"
        navItems={getWorkspaceNavItems()}
        onClose={() => setSidebarOpen(false)}
        onSelect={handleSection}
        open={sidebarOpen}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <DashboardTopbar title="WhatsApp Logs"
          initials={me?.name.trim().charAt(0).toUpperCase() || 'A'}
          userEmail={me?.email}
          userName={me?.name}
          onMenuOpen={() => setSidebarOpen(true)}
          navigationOpen={sidebarOpen}
        />
        <div className="workspace-content space-y-5">
          <section className="workspace-panel" aria-labelledby="activity-log-title">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] p-4 sm:px-5">
              <h2 id="activity-log-title" className="text-base font-semibold">Notification log</h2>
              <CompanyPicker compact />
            </header>

            {!canLoadCompanyData ? (
              <CompanyDataUnavailable />
            ) : !currentResult ? (
              <WorkspaceLoading message="Loading WhatsApp logs…" />
            ) : currentResult.error !== undefined ? (
              <div className="flex min-h-32 flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
                <div role="alert" className="min-w-0 [overflow-wrap:anywhere]">
                  <p className="text-sm font-semibold text-[var(--danger)]">
                    Unable to load WhatsApp activity
                  </p>
                  <p className="mt-1 text-sm text-[var(--muted)]">{currentResult.error}</p>
                </div>
                <button
                  type="button"
                  className="overview-outline-action"
                  onClick={() => {
                    setResult(null);
                    loadData();
                  }}
                >
                  Try again
                </button>
              </div>
            ) : logs.length > 0 ? (
              <ul role="list" className="divide-y divide-[var(--line)]">
                {logs.map((log) => (
                  <ActivityEntry key={log.id} log={log} />
                ))}
              </ul>
            ) : (
              <div className="flex min-h-32 items-center gap-3 px-4 py-5 sm:px-5">
                <span className="overview-metric-icon">
                  <WorkspaceIcon name="messages-square" className="size-[18px]" />
                </span>
                <div>
                  <p className="text-sm font-semibold">
                    {totalLogs ? 'No WhatsApp activity on this page' : 'No WhatsApp activity yet'}
                  </p>
                  <p className="mt-1 text-sm text-[var(--muted)]">
                    {totalLogs
                      ? 'Use pagination to check another page.'
                      : 'Task and report notifications will appear here when recorded.'}
                  </p>
                </div>
              </div>
            )}

            {totalLogs > 0 && (
              <div className="border-t border-[var(--line)] px-4 py-3 sm:px-5">
                <PaginationBar
                  busy={!currentResult}
                  itemLabel="Notifications"
                  page={Math.min(query.page, totalPages)}
                  perPage={query.perPage}
                  total={totalLogs}
                  totalPages={totalPages}
                  onPageChange={(page) => setQuery({ ...query, page })}
                  onPerPageChange={(perPage) => setQuery({ page: 1, perPage })}
                />
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
