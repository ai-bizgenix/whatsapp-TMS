'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowDownTrayIcon, ArrowLeftIcon, ChevronRightIcon, PaperAirplaneIcon } from '@heroicons/react/24/outline';
import { BrandedLoader } from '../../components/BrandedLoader';
import { DashboardSidebar, DashboardTopbar } from '../../components/DashboardShell';
import { PaginationBar } from '../../components/PaginationBar';
import { useCurrentUser } from '../../components/SessionBoundary';
import { WorkspaceIcon } from '../../components/WorkspaceIcon';
import { isAdminRole, isSupervisorRole } from '../lib/roles.mjs';
import { getWorkspaceNavItems, routeSection } from '../lib/workspace';
import { AssistanceThread } from './AssistanceThread';
import type { PaginatedResponse } from '../dashboard/types';
import { assistanceApi, assistanceHref, type AssistanceConversation } from './assistance-api';
import { assistanceTaskDescription } from './task-description';

function RequestGroup({ title, sent = false, rows, selectedId, selectedCompany }: {
  title: string;
  sent?: boolean;
  rows: AssistanceConversation[];
  selectedId: string | null;
  selectedCompany: string | null;
}) {
  const Icon = sent ? PaperAirplaneIcon : ArrowDownTrayIcon;

  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface-strong)]" aria-label={title}>
      <h2 className="flex items-center gap-2 border-b border-[var(--line)] bg-[var(--workspace-field-bg)] px-3 py-3 text-base font-semibold sm:px-4">
        <Icon aria-hidden="true" className="size-5 shrink-0 text-[var(--workspace-primary)]" />
        {title}
      </h2>
      {rows.length === 0 ? (
        <p className="p-3 text-sm text-[var(--muted)] sm:px-4">
          {sent ? 'Your sent requests will appear here.' : 'Incoming requests will appear here.'}
        </p>
      ) : (
        <ul className="grid gap-2 p-2.5 sm:p-3">
          {rows.map((conversation) => {
            const selected = conversation.id === selectedId && conversation.companyId === selectedCompany;
            const description = assistanceTaskDescription(conversation);
            return (
              <li key={conversation.id} className="min-w-0">
                <Link href={assistanceHref(conversation)} aria-current={selected ? 'page' : undefined}
                  className={`flex items-center gap-2 rounded-lg border p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--workspace-primary)] ${selected ? 'border-[var(--workspace-primary)] bg-[var(--workspace-accent-soft)]' : 'border-[var(--line)] hover:border-[var(--workspace-primary)] hover:bg-[var(--workspace-field-bg)]'}`}>
                  <div className="grid min-w-0 flex-1 gap-1">
                    <span className="font-semibold leading-snug [overflow-wrap:anywhere]">{conversation.taskTitle}</span>
                    <span className="text-sm text-[var(--muted)] [overflow-wrap:anywhere]">
                      {sent ? 'To ' + conversation.recipientName : (
                        <>From <strong className="font-bold text-[var(--text)]">{conversation.requesterName}</strong></>
                      )}
                    </span>
                    {description ? (
                      <span className="truncate text-sm text-[var(--muted)]">
                        <span className="font-semibold">Task description</span>{' · '}{description}
                      </span>
                    ) : null}
                    <span className="truncate text-sm text-[var(--muted)]">
                      <span className="font-semibold">Request</span>{' · '}{conversation.initialMessage}
                    </span>
                    <span className={`mt-1 justify-self-start rounded-full px-2 py-0.5 text-xs font-semibold ${conversation.replied ? 'bg-[var(--workspace-accent-soft)] text-[var(--workspace-primary)]' : 'border border-[var(--line)] bg-[var(--surface-strong)] text-[var(--muted)]'}`}>
                      {conversation.replied ? 'Replied' : 'Awaiting reply'}
                    </span>
                  </div>
                  <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-[var(--muted)]" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function AssistanceWorkspace() {
  const router = useRouter();
  const search = useSearchParams();
  const selectedId = search.get('conversation');
  const selectedCompany = search.get('company');
  const selected = selectedId && selectedCompany ? { id: selectedId, companyId: selectedCompany } : undefined;
  const user = useCurrentUser();
  const supervisor = isSupervisorRole(user?.roles);
  const admin = isAdminRole(user?.roles);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [result, setResult] = useState<{ data?: PaginatedResponse<AssistanceConversation>; error?: string; requestedPage: number }>();
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const mobileBack = useRef<HTMLAnchorElement>(null);
  const inbox = useRef<HTMLElement>(null);
  const wasSelected = useRef(false);

  useEffect(() => {
    if (window.matchMedia('(min-width: 1024px)').matches) {
      wasSelected.current = Boolean(selectedId && selectedCompany);
      return;
    }
    if (selectedId && selectedCompany) {
      mobileBack.current?.focus();
    } else if (wasSelected.current) {
      inbox.current?.focus();
    }
    wasSelected.current = Boolean(selectedId && selectedCompany);
  }, [selectedCompany, selectedId]);

  useEffect(() => {
    const request = new AbortController();
    let latest = 0;
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return;
      const sequence = ++latest;
      try {
        const data = await assistanceApi<PaginatedResponse<AssistanceConversation>>('?page=' + page, undefined, { signal: request.signal });
        if (!request.signal.aborted && sequence === latest) setResult({ data, requestedPage: page });
      } catch (failure) {
        if (!request.signal.aborted && sequence === latest) {
          setResult({ error: failure instanceof Error ? failure.message : 'Could not load assistance.', requestedPage: page });
        }
      }
    };
    void refresh();
    const interval = window.setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [attempt, page]);

  return (
    <main className="workspace-shell min-h-dvh lg:flex">
      <DashboardSidebar activeSection="assistance" navItems={getWorkspaceNavItems()} open={sidebarOpen}
        onClose={() => setSidebarOpen(false)} onSelect={(section) => { setSidebarOpen(false); routeSection(router, section); }} />
      <div className="flex min-w-0 flex-1 flex-col">
        <DashboardTopbar title="Assistance" initials={user?.name.charAt(0).toUpperCase() || 'A'}
          navigationOpen={sidebarOpen} onMenuOpen={() => setSidebarOpen(true)} />
        <div className="workspace-gutter mx-auto grid w-full max-w-[96rem] items-start gap-4 py-4 lg:grid-cols-[minmax(15rem,21rem)_minmax(0,1fr)] xl:gap-5">
          <aside ref={inbox} tabIndex={-1} aria-label="Assistance requests" aria-busy={result?.requestedPage !== page}
            className={`min-w-0 gap-3 lg:grid ${selected ? 'hidden' : 'grid'}`}>
            {!result ? <p role="status" className="workspace-panel p-4 text-sm text-[var(--muted)]">Loading assistance…</p> : null}
            {result?.error ? <div className="workspace-panel grid justify-items-start gap-2 p-4">
              <p role="alert" className="text-sm text-[var(--danger)]">{result.error}</p>
              <button className="overview-outline-action" type="button" onClick={() => { setResult(undefined); setAttempt((n) => n + 1); }}>Try again</button>
            </div> : null}
            {result?.data ? <>
              {admin || supervisor ? (
                <RequestGroup title={supervisor ? 'Requests from employees' : 'Received requests'}
                  rows={result.data.items.filter(({ sent }) => !sent)} selectedId={selectedId} selectedCompany={selectedCompany} />
              ) : null}
              {!admin ? (
                <RequestGroup title={supervisor ? 'Requests sent to Admin' : 'Sent requests'} sent
                  rows={result.data.items.filter(({ sent }) => sent)} selectedId={selectedId} selectedCompany={selectedCompany} />
              ) : null}
              {result.data.total > result.data.perPage ? <div className="workspace-panel min-w-0 px-2.5 py-2">
                <PaginationBar itemLabel="Requests" {...result.data} totalPages={Math.ceil(result.data.total / result.data.perPage)}
                  busy={result.requestedPage !== page} onPageChange={setPage} />
              </div> : null}
            </> : null}
          </aside>
          {selected ? (
            <section aria-label="Selected assistance conversation" className="workspace-panel min-w-0 p-3 sm:p-5">
              <div className="mb-3 lg:hidden">
                <Link ref={mobileBack} href="/assistance" className="overview-outline-action">
                  <ArrowLeftIcon aria-hidden="true" className="size-4" />
                  Back to requests
                </Link>
              </div>
              <AssistanceThread key={selected.companyId + ':' + selected.id} {...selected} compact={supervisor}
                onReply={() => setAttempt((n) => n + 1)} />
            </section>
          ) : (
            <div className="workspace-panel hidden min-h-52 place-content-center justify-items-center gap-3 p-6 text-center lg:grid">
              <WorkspaceIcon name="messages-square" className="size-6 text-[var(--workspace-primary)]" />
              <p className="text-sm text-[var(--muted)]">Select a request to view its task and messages.</p>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

export default function AssistancePage() {
  return <Suspense fallback={<BrandedLoader message="Loading assistance…" />}><AssistanceWorkspace /></Suspense>;
}
