'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon, MagnifyingGlassMinusIcon, MagnifyingGlassPlusIcon } from '@heroicons/react/24/outline';
import type { PDFDocumentLoadingTask } from 'pdfjs-dist';
import type { PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
import 'pdfjs-dist/legacy/web/pdf_viewer.css';

export function ReportPdfPreview({ url, label }: { url: string; label: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<PDFViewer>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const abort = new AbortController();
    const { signal } = abort;
    let loadingTask: PDFDocumentLoadingTask | undefined;
    let viewer: PDFViewer | undefined;
    let linkService: PDFLinkService | undefined;
    let resizeObserver: ResizeObserver | undefined;

    async function load() {
      const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const { EventBus, LinkTarget, PDFLinkService, PDFViewer } = await import('pdfjs-dist/legacy/web/pdf_viewer.mjs');
      if (signal.aborted || !container) return;

      pdf.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).href;
      const eventBus = new EventBus();
      linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK });
      const viewerOptions = {
        container,
        eventBus,
        linkService,
        annotationEditorMode: pdf.AnnotationEditorType.DISABLE,
        abortSignal: signal,
      };
      const reportViewer = new PDFViewer(viewerOptions);
      viewer = reportViewer;
      viewerRef.current = reportViewer;
      linkService.setViewer(reportViewer);

      eventBus.on('pagesinit', () => {
        reportViewer.currentScaleValue = 'page-width';
        setPageCount(reportViewer.pagesCount);
        resizeObserver = new ResizeObserver(() => {
          if (reportViewer.currentScaleValue === 'page-width') reportViewer.currentScaleValue = 'page-width';
        });
        resizeObserver.observe(container);
      }, { signal });
      eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => setPage(pageNumber), { signal });
      eventBus.on('pagerendered', ({ error }: { error?: Error }) => {
        setStatus((previous) => error ? 'error' : previous === 'loading' ? 'ready' : previous);
      }, { signal });

      // The preview and the download use the same PDF. PDF.js handles link targets in the preview.
      loadingTask = pdf.getDocument({ url });
      const document = await loadingTask.promise;
      if (signal.aborted) return;
      linkService.setDocument(document);
      reportViewer.setDocument(document);
    }

    void load().catch(() => { if (!signal.aborted) setStatus('error'); });

    return () => {
      abort.abort();
      resizeObserver?.disconnect();
      viewerRef.current = null;
      viewer?.setDocument(null);
      linkService?.setDocument(null);
      void loadingTask?.destroy().catch(() => {});
    };
  }, [url]);

  if (status === 'error') {
    return (
      <p role="alert" className="border-t border-[var(--line)] p-4 text-sm text-[var(--muted)] sm:px-5">
        Inline PDF viewing is unavailable. Use Download PDF to open the report.
      </p>
    );
  }

  return (
    <div className="relative flex h-[70dvh] min-h-80 flex-col border-t border-[var(--line)] lg:h-[calc(100dvh-11rem)]">
      {status === 'ready' ? (
        <div className="flex flex-wrap items-center gap-1 border-b border-[var(--line)] p-2 text-sm sm:px-4">
          <button type="button" className="overview-text-action p-2" aria-label="Previous page" disabled={page <= 1} onClick={() => viewerRef.current?.previousPage()}>
            <ChevronLeftIcon aria-hidden="true" className="size-4" />
          </button>
          <span className="tabular-nums">Page {page} of {pageCount}</span>
          <button type="button" className="overview-text-action p-2" aria-label="Next page" disabled={page >= pageCount} onClick={() => viewerRef.current?.nextPage()}>
            <ChevronRightIcon aria-hidden="true" className="size-4" />
          </button>
          <button type="button" className="overview-text-action ml-2 p-2" aria-label="Zoom out" onClick={() => viewerRef.current?.decreaseScale()}>
            <MagnifyingGlassMinusIcon aria-hidden="true" className="size-4" />
          </button>
          <button type="button" className="overview-text-action p-2" aria-label="Zoom in" onClick={() => viewerRef.current?.increaseScale()}>
            <MagnifyingGlassPlusIcon aria-hidden="true" className="size-4" />
          </button>
          <button type="button" className="overview-text-action p-2" onClick={() => {
            if (viewerRef.current) viewerRef.current.currentScaleValue = 'page-width';
          }}>
            Fit width
          </button>
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1 bg-[var(--workspace-hover)]">
        <div
          ref={containerRef}
          role="region"
          aria-label={label}
          aria-busy={status === 'loading'}
          tabIndex={0}
          className="absolute inset-0 overflow-auto"
        >
          <div className="pdfViewer" />
        </div>
        {status === 'loading' ? (
          <p role="status" className="pointer-events-none absolute inset-x-0 top-0 p-4 text-sm text-[var(--muted)] sm:px-5">
            Loading PDF preview…
          </p>
        ) : null}
      </div>
    </div>
  );
}
