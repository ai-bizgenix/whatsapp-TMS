'use client';

import { useState, useSyncExternalStore } from 'react';
import styles from './admin-dashboard.module.css';

const desktop = '(min-width: 48rem)';
const tall = '(min-height: 46rem)';
const short = '(max-height: 41.5rem)';

function subscribe(onChange: () => void) {
  const queries = [desktop, tall, short].map((query) => window.matchMedia(query));
  queries.forEach((query) => query.addEventListener('change', onChange));
  return () => queries.forEach((query) => query.removeEventListener('change', onChange));
}

function readDensity() {
  if (window.matchMedia(short).matches) return 1;
  if (!window.matchMedia(desktop).matches) return 0;
  return window.matchMedia(tall).matches ? 3 : 2;
}

export function useDashboardPage<T>(rows: readonly T[], mobileSize = 2) {
  const viewportSize = useSyncExternalStore(subscribe, readDensity, () => 0);
  const size = viewportSize || mobileSize;
  const [offset, setOffset] = useState(0);
  const count = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.min(Math.floor(offset / size), count - 1);
  const items = rows.slice(page * size, (page + 1) * size);
  return { items, page, count, setPage: (next: number) => setOffset(next * size) };
}

export function DashboardPagination({ label, page, count, setPage }: {
  label: string;
  page: number;
  count: number;
  setPage: (page: number) => void;
}) {
  if (count <= 1) return null;

  return (
    <select
      aria-label={`${label} page`}
      className={`workspace-field ${styles.pagination}`}
      value={page}
      onChange={(event) => setPage(Number(event.target.value))}
    >
      {Array.from({ length: count }, (_, index) => (
        <option key={index} value={index}>{index + 1}/{count}</option>
      ))}
    </select>
  );
}
