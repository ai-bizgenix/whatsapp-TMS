'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowDownTrayIcon, ArrowPathIcon, DocumentTextIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { DashboardSidebar, DashboardTopbar } from '../../components/DashboardShell';
import { useCurrentUser } from '../../components/SessionBoundary';
import type { SectionKey } from '../dashboard/types';
import { ApiError, apiBlob } from '../lib/api';
import { INDIA_TIME_ZONE } from '../lib/date';
import { useLatestRequest } from '../lib/useLatestRequest';
import { getWorkspaceNavItems, routeSection } from '../lib/workspace';
import { ReportPdfPreview } from './ReportPdfPreview';

const reportCodes = ['PSA', 'PDC', 'AN'] as const;
type ReportCode = (typeof reportCodes)[number];
type ReportPreview = { code: ReportCode; date: string; url: string; inline: boolean };

const indiaDate = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: INDIA_TIME_ZONE,
});

function todayInIndia() {
  const parts = indiaDate.formatToParts(new Date());
  const part = (type: 'year' | 'month' | 'day') => parts.find((value) => value.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export default function DailyReportsPage() {
  const router = useRouter();
  const user = useCurrentUser();
  const requests = useLatestRequest();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [pending, setPending] = useState<ReportCode>();
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<ReportPreview>();
  const inFlight = useRef(false);
  const previewUrl = useRef<string | null>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const buttons = useRef<Partial<Record<ReportCode, HTMLButtonElement | null>>>({});
  const returnFocus = useRef<ReportCode | null>(null);

  const releasePreview = useCallback(() => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
  }, []);
  useEffect(() => releasePreview, [releasePreview]);

  useEffect(() => {
    if (preview) previewHeading.current?.focus();
    else if (!pending && returnFocus.current) {
      buttons.current[returnFocus.current]?.focus();
      returnFocus.current = null;
    }
  }, [pending, preview]);

  async function generateReport(code: ReportCode) {
    if (inFlight.current) return;
    const request = requests.begin();
    const date = todayInIndia();
    inFlight.current = true;
    returnFocus.current = code;
    setPending(code);
    setError('');

    try {
      const pdf = await apiBlob(`/reports/daily-task-report/${code}?date=${date}`, {
        headers: { Accept: 'application/pdf' },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(65000)]),
      });
      const validPdf = pdf.type === 'application/pdf' && await pdf.slice(0, 5).text() === '%PDF-';
      if (!request.isCurrent()) return;
      if (!validPdf) {
        setError(`The ${code} Report response was not a valid PDF. Select ${code} Report to try again.`);
        return;
      }

      releasePreview();
      const url = URL.createObjectURL(pdf);
      previewUrl.current = url;
      setPreview({ code, date, url, inline: navigator.pdfViewerEnabled !== false });
    } catch (failure) {
      if (!request.isCurrent()) return;
      const message = failure instanceof ApiError && failure.status === 403
        ? `You don’t have access to ${code} Report.`
        : `Unable to generate ${code} Report. Select ${code} Report to try again.`;
      setError(message);
    } finally {
      inFlight.current = false;
      if (request.isCurrent()) setPending(undefined);
    }
  }

  function closePreview() {
    releasePreview();
    setPreview(undefined);
  }

  function handleSection(section: SectionKey) {
    setSidebarOpen(false);
    routeSection(router, section);
  }

  return (
    <main className="workspace-shell min-h-dvh lg:flex">
      <DashboardSidebar
        activeSection="daily-reports"
        navItems={getWorkspaceNavItems()}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onSelect={handleSection}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <DashboardTopbar
          title="Daily Reports"
          initials={user?.name.trim().charAt(0).toUpperCase() || 'A'}
          userEmail={user?.email}
          userName={user?.name}
          navigationOpen={sidebarOpen}
          onMenuOpen={() => setSidebarOpen(true)}
        />
        <div className="workspace-content">
          {preview ? (
            <section className="workspace-panel overflow-hidden" aria-labelledby="report-preview-title">
              <header className="flex flex-wrap items-center justify-between gap-3 p-4 sm:px-5">
                <h2 id="report-preview-title" ref={previewHeading} tabIndex={-1} className="text-lg font-semibold tracking-tight">
                  {preview.code} Report
                </h2>
                <div className="flex flex-wrap gap-2">
                  <a className="overview-outline-action" href={preview.url} download={`tms-daily-task-report-${preview.code}-${preview.date}.pdf`}>
                    <ArrowDownTrayIcon aria-hidden="true" className="size-4" />
                    Download PDF
                  </a>
                  <button type="button" className="overview-outline-action" onClick={closePreview}>
                    <XMarkIcon aria-hidden="true" className="size-4" />
                    Close preview
                  </button>
                </div>
              </header>
              {preview.inline ? (
                <ReportPdfPreview key={preview.url} url={preview.url} label={`${preview.code} Report PDF preview`} />
              ) : (
                <p className="border-t border-[var(--line)] p-4 text-sm text-[var(--muted)] sm:px-5">
                  Inline PDF viewing is unavailable in this browser. Use Download PDF to open the report.
                </p>
              )}
            </section>
          ) : (
            <section className="workspace-panel p-4 sm:p-5" aria-label="Generate a daily report">
              <div className="grid max-w-2xl gap-3 sm:grid-cols-3" aria-busy={!!pending}>
                {reportCodes.map((code) => (
                  <button
                    key={code}
                    ref={(button) => { buttons.current[code] = button; }}
                    type="button"
                    className="workspace-primary flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold disabled:cursor-wait disabled:opacity-65"
                    disabled={!!pending}
                    onClick={() => { void generateReport(code); }}
                  >
                    {pending === code
                      ? <ArrowPathIcon aria-hidden="true" className="size-4 motion-safe:animate-spin" />
                      : <DocumentTextIcon aria-hidden="true" className="size-4" />}
                    {code} Report
                  </button>
                ))}
              </div>
              <p role="status" className="text-sm text-[var(--muted)] not-empty:mt-3">
                {pending ? `Generating ${pending} Report…` : ''}
              </p>
              {error ? <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p> : null}
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
