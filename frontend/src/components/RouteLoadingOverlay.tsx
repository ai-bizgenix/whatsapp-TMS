'use client';

import { useEffect, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { BrandedLoader } from './BrandedLoader';
import { createNavigationTracker } from '../app/lib/navigation-state';
import { getSessionIdentity, subscribeSession } from '../app/lib/auth';

const ROUTE_LOADING_EVENT = 'ems-route-loading-start';
export function RouteLoadingOverlay() {
  const pathname = usePathname(); const search = useSearchParams();
  const [loading, setLoading] = useState(false);
  const [tracker] = useState(() => createNavigationTracker(setLoading,
    (callback, delay) => window.setTimeout(callback, delay), timer => window.clearTimeout(timer as number)));
  useEffect(() => {
    const start = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === 'string') tracker.start(event.detail, window.location.href);
    };
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      const anchor = event.target instanceof Element ? event.target.closest('a') : null;
      if (anchor instanceof HTMLAnchorElement && !anchor.target && !anchor.hasAttribute('download')) tracker.start(anchor.href, window.location.href);
    };
    // Bubble phase honors consumers that prevent default navigation.
    document.addEventListener('click', click);
    window.addEventListener(ROUTE_LOADING_EVENT, start);
    const history = () => tracker.reset();
    window.addEventListener('popstate', history);
    let identity = getSessionIdentity();
    const unsubscribe = subscribeSession(() => {
      const next = getSessionIdentity(); if (identity !== next) tracker.reset(); identity = next;
    });
    return () => {
      document.removeEventListener('click', click); window.removeEventListener(ROUTE_LOADING_EVENT, start);
      window.removeEventListener('popstate', history); unsubscribe(); tracker.dispose();
    };
  }, [tracker]);
  useEffect(() => { tracker.complete(window.location.href); }, [pathname, search, tracker]);
  return loading ? <BrandedLoader message="Loading workspace..." overlay /> : null;
}
