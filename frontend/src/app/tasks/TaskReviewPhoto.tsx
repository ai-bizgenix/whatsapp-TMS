'use client';

import { PhotoIcon } from '@heroicons/react/24/outline';
import Image from 'next/image';
import { useEffect, useId, useState } from 'react';
import { showErrorToast } from '../lib/customToast';

type ReadPhoto = (itemId: string, signal: AbortSignal) => Promise<Blob>;
type PhotoResult = { itemId: string; readPhoto: ReadPhoto; attempt: number; url?: string };

export async function openTaskReviewPhoto({ itemId, readPhoto }: { itemId: string; readPhoto: ReadPhoto }) {
  const tab = window.open('about:blank', '_blank');
  if (!tab) {
    showErrorToast('Photo unavailable', 'Allow pop-ups for this site and try again.');
    return;
  }
  tab.opener = null;

  try {
    const photo = await readPhoto(itemId, new AbortController().signal);
    if (tab.closed) return;
    if (!/^image\/(?:jpeg|png|webp)$/.test(photo.type)) throw new Error('Invalid photo response.');
    const url = URL.createObjectURL(photo);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    tab.location.replace(url);
  } catch {
    if (tab.closed) return;
    tab.close();
    showErrorToast('Photo unavailable', 'Could not load the photo. Try again.');
  }
}

export function TaskReviewPhoto({ itemId, alt, readPhoto }: { itemId: string; alt: string; readPhoto: ReadPhoto }) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<PhotoResult>();
  const previewId = useId();
  const current = result?.itemId === itemId && result.readPhoto === readPhoto && result.attempt === attempt ? result : undefined;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let url: string | undefined;
    void readPhoto(itemId, controller.signal).then((photo) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(photo);
      setResult({ itemId, readPhoto, attempt, url });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ itemId, readPhoto, attempt });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt, itemId, open, readPhoto]);

  return (
    <div>
      <button type="button" className="overview-outline-action min-h-11"
        aria-controls={previewId} aria-expanded={open} onClick={() => { setResult(undefined); setOpen(!open); }}>
        <PhotoIcon aria-hidden="true" className="size-4" />
        {open ? 'Hide photo' : 'View photo'}
      </button>
      <div id={previewId} hidden={!open} aria-busy={open && !current}>
        {open && !current ? <p role="status" className="mt-1 text-sm text-[var(--muted)]">Loading photo…</p> : null}
        {open && current?.url ? (
          <Image src={current.url} alt={alt} width={320} height={240} unoptimized
            className="mt-2 h-auto max-h-64 w-auto max-w-full rounded-lg object-contain"
            onError={() => setResult({ itemId, readPhoto, attempt })} />
        ) : null}
        {open && current && !current.url ? (
          <div className="flex flex-wrap items-center gap-1">
            <p role="alert" className="text-sm text-[var(--danger)]">Could not load the photo.</p>
            <button type="button" className="overview-text-action min-h-11"
              onClick={() => setAttempt((previous) => previous + 1)}>Retry photo</button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
