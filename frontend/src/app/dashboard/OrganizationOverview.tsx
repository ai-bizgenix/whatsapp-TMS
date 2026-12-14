'use client';

import { useEffect, useState } from 'react';
import { PaginationBar } from '../../components/PaginationBar';
import { WorkspaceLoading } from '../../components/WorkspaceLoading';
import { api } from '../lib/api';
import styles from './admin-dashboard.module.css';

type Row = {
  id: string;
  name: string;
  subcategoryName?: string | null;
  inProgress: number;
  completed: number;
};

type Overview = { companyId: string; departments: Row[]; employees?: Row[] };

function OverviewTable({ title, label, rows }: { title: string; label: string; rows: Row[] }) {
  return (
    <section aria-label={title} className="workspace-panel min-w-0 overflow-hidden">
      <h2 className="border-b border-[var(--line)] p-4 font-semibold sm:px-5">{title}</h2>
      {rows.length ? (
        <table className="workspace-table w-full table-fixed text-left text-sm">
          <thead><tr>
            <th scope="col">{label}</th>
            <th scope="col" className="w-[19%] text-right">Ongoing</th>
            <th scope="col" className="w-[24%] text-right [overflow-wrap:anywhere]">Completed</th>
          </tr></thead>
          <tbody>{rows.map(({ id, name, subcategoryName, inProgress, completed }) => (
            <tr key={id}>
              <th scope="row" className="font-medium [overflow-wrap:anywhere]">
                {name}
                {subcategoryName ? <span className="block text-xs font-normal text-[var(--muted)]">{subcategoryName}</span> : null}
              </th>
              <td className="text-right tabular-nums">{inProgress}</td>
              <td className="text-right tabular-nums">{completed}</td>
            </tr>
          ))}</tbody>
        </table>
      ) : <p className="p-4 text-sm text-[var(--muted)] sm:px-5">No {label.toLowerCase()}s available.</p>}
    </section>
  );
}

function CompactEmployeeOverview({ rows }: { rows: Row[] }) {
  const [requestedPage, setPage] = useState(1);
  const perPage = 10;
  const totalPages = Math.max(1, Math.ceil(rows.length / perPage));
  const page = Math.min(requestedPage, totalPages);
  const start = (page - 1) * perPage;
  const employees = rows.slice(start, start + perPage);

  return (
    <section aria-label="Employee stats">
      {totalPages > 1 ? (
        <header className={`${styles.panelHeader} py-1.5`}>
          <div className="min-w-0 flex-1">
            <PaginationBar itemLabel="Employees" page={page} perPage={perPage}
              total={rows.length} totalPages={totalPages} onPageChange={setPage} />
          </div>
        </header>
      ) : null}
      {rows.length ? (
        <ul className="divide-y divide-[var(--line)]">
          {employees.map(({ id, name, inProgress, completed }) => (
            <li key={id} className={styles.organizationRow}>
              <p className="text-sm font-semibold [overflow-wrap:anywhere]">{name}</p>
              <dl className={styles.organizationCounts}>
                <div><dt>Ongoing</dt><dd>{inProgress}</dd></div>
                <div><dt>Done</dt><dd>{completed}</dd></div>
              </dl>
            </li>
          ))}
        </ul>
      ) : <p className="p-3 text-sm text-[var(--muted)]">No employees available.</p>}
    </section>
  );
}

export function OrganizationOverview({ companyId, employeesOnly = false }: { companyId: string; employeesOnly?: boolean }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: Overview; error?: string }>();
  const key = companyId + ':' + attempt;
  const current = result?.key === key ? result : undefined;

  useEffect(() => {
    const request = new AbortController();
    void api<Overview>('/dashboard', { headers: { 'x-company-id': companyId }, signal: request.signal }).then(
      (data) => {
        if (request.signal.aborted) return;
        setResult(data.companyId === companyId ? { key, data } : { key, error: 'The overview belongs to a different company.' });
      },
      (error) => {
        if (!request.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : 'Unable to load the overview.' });
      },
    );
    return () => request.abort();
  }, [companyId, key]);

  if (!current) return <WorkspaceLoading message="Loading organization overview…" />;
  if (!current.data) return (
    <div className="workspace-panel flex flex-wrap items-center justify-between gap-2 p-4">
      <p role="alert" className="text-sm text-[var(--danger)]">{current.error}</p>
      <button type="button" className="overview-outline-action" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
    </div>
  );
  if (employeesOnly) return <CompactEmployeeOverview rows={current.data.employees ?? []} />;
  return (
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[repeat(auto-fit,minmax(26rem,1fr))]">
      {current.data.employees ? <OverviewTable title="Employee overview" label="Employee" rows={current.data.employees} /> : null}
      <OverviewTable title="Department workload" label="Department" rows={current.data.departments} />
    </div>
  );
}
