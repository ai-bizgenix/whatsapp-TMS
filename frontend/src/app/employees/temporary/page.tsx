'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { EyeIcon, PencilSquareIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';
import { CompanyPicker } from '../../../components/CompanyPicker';
import { DashboardSidebar, DashboardTopbar } from '../../../components/DashboardShell';
import { PaginationBar } from '../../../components/PaginationBar';
import { useCurrentUser } from '../../../components/SessionBoundary';
import { WorkspaceLoading } from '../../../components/WorkspaceLoading';
import { CompanyDataUnavailable, useCompanies } from '../../companies/company-workspace';
import type { PaginatedResponse } from '../../dashboard/types';
import { api } from '../../lib/api';
import { showSuccessToast } from '../../lib/customToast';
import { formatDateInIndia } from '../../lib/date';
import { canManageTasks, isAdminRole } from '../../lib/roles.mjs';
import { useLatestRequest } from '../../lib/useLatestRequest';
import { getWorkspaceNavItems, routeSection } from '../../lib/workspace';
import { temporaryDirectoryPath, type DirectoryEmployee } from '../temporary-directory';
import { TemporaryEmployeeAction, type EmployeeAction } from './TemporaryEmployeeAction';
import { TemporaryEmployeeDetails } from './TemporaryEmployeeDetails';

const perPage = 25;
const iconButton = 'overview-outline-action inline-flex size-11 shrink-0 justify-center px-0';

function DirectoryRow({ employee, companyName, onView, onAction }: {
  employee: DirectoryEmployee;
  companyName: string;
  onView: () => void;
  onAction: (action: EmployeeAction) => void;
}) {
  return (
    <li className="grid min-w-0 gap-3 border-b border-[var(--line)] p-3 last:border-0 sm:p-4 lg:grid-cols-[minmax(10rem,1fr)_minmax(0,2fr)_auto] lg:items-center">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <h2 className="font-semibold">{employee.name}</h2>
        <span className={'mt-1 inline-flex rounded-full border border-[var(--line)] px-2.5 py-0.5 text-xs font-semibold ' +
          (employee.isActive ? 'bg-[var(--workspace-accent-soft)] text-[var(--workspace-primary)]' : 'bg-[var(--workspace-field-bg)] text-[var(--muted)]')}>
          {employee.isActive ? 'Active' : 'Archived'}
        </span>
      </div>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm [overflow-wrap:anywhere] xl:grid-cols-4">
        <div><dt className="font-medium">Company</dt><dd className="text-[var(--muted)]">{employee.companyName ?? companyName}</dd></div>
        <div><dt className="font-medium">Department</dt><dd className="text-[var(--muted)]">{employee.departmentName ?? 'Department unavailable'}</dd></div>
        <div><dt className="font-medium">Created</dt><dd className="text-[var(--muted)]">{formatDateInIndia(employee.createdAt)}</dd></div>
        {employee.creatorName ? <div><dt className="font-medium">Created by</dt><dd className="text-[var(--muted)]">{employee.creatorName}</dd></div> : null}
      </dl>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={iconButton} aria-label={'View ' + employee.name} title="View tasks" onClick={onView}>
          <EyeIcon aria-hidden="true" className="size-4" />
        </button>
        <button type="button" className={iconButton} aria-label={'Edit name for ' + employee.name} title="Edit name" onClick={() => onAction('edit')}>
          <PencilSquareIcon aria-hidden="true" className="size-4" />
        </button>
        {employee.isActive ? (
          <button type="button" className={`${iconButton} text-[var(--danger)]`} aria-label={'Archive ' + employee.name}
            title="Archive employee" onClick={() => onAction('archive')}>
            <XMarkIcon aria-hidden="true" className="size-4" />
          </button>
        ) : (
          <button type="button" className="overview-outline-action min-h-11" aria-label={'Restore ' + employee.name}
            onClick={() => onAction('restore')}>Restore</button>
        )}
      </div>
    </li>
  );
}

function ScopedDirectory({ companyId, companyName, admin }: { companyId: string; companyName: string; admin: boolean }) {
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; page?: PaginatedResponse<DirectoryEmployee>; error?: string }>();
  const [selected, setSelected] = useState<DirectoryEmployee>();
  const [dialog, setDialog] = useState<{ employee: DirectoryEmployee; action: EmployeeAction }>();
  const requests = useLatestRequest();
  const heading = useRef<HTMLHeadingElement>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  const archivedTab = useRef<HTMLButtonElement>(null);
  const key = JSON.stringify([companyId, status, page, attempt]);
  const current = result?.key === key ? result : undefined;

  useEffect(() => {
    const request = requests.begin();
    const query = new URLSearchParams({ status, page: String(page), perPage: String(perPage) });
    void api<PaginatedResponse<DirectoryEmployee>>(temporaryDirectoryPath + '?' + query, {
      headers: { 'x-company-id': companyId }, signal: request.signal,
    }).then((data) => {
      if (request.isCurrent()) setResult({ key, page: data });
    }, (error: unknown) => {
      if (request.isCurrent()) setResult({ key, error: error instanceof Error ? error.message : 'Unable to load the directory.' });
    });
    return request.cancel;
  }, [companyId, key, page, requests, status]);

  function returnToDirectory() {
    setSelected(undefined);
    requestAnimationFrame(() => heading.current?.focus());
  }

  function onSaved(employee: DirectoryEmployee, action: EmployeeAction) {
    const title = action === 'archive' ? 'Employee archived' : action === 'restore' ? 'Employee restored' : 'Employee name updated';
    showSuccessToast(title, employee.name);
    setAttempt((value) => value + 1);
    requestAnimationFrame(() => (status === 'active' ? activeTab.current : archivedTab.current)?.focus());
  }

  return (
    <>
      <div className="workspace-panel flex flex-wrap items-center justify-between gap-3 p-3 sm:p-4">
        <Link href="/employees" className="overview-outline-action min-h-11">Back to Team</Link>
        <CompanyPicker compact disabled={!!dialog} />
      </div>
      {selected ? (
        <TemporaryEmployeeDetails key={selected.id} employee={selected} admin={admin} onBack={returnToDirectory} />
      ) : (
        <section className="workspace-panel min-w-0" aria-labelledby="temporary-directory-heading" aria-busy={!current}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] p-3 sm:p-4">
            <h1 id="temporary-directory-heading" ref={heading} tabIndex={-1} className="text-lg font-semibold">Temporary employees</h1>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Employee status">
              <button ref={activeTab} type="button" aria-pressed={status === 'active'}
                className="overview-outline-action min-h-11 aria-pressed:bg-[var(--workspace-accent-soft)]"
                onClick={() => { setStatus('active'); setPage(1); }}>Active</button>
              <button ref={archivedTab} type="button" aria-pressed={status === 'archived'}
                className="overview-outline-action min-h-11 aria-pressed:bg-[var(--workspace-accent-soft)]"
                onClick={() => { setStatus('archived'); setPage(1); }}>Archived</button>
            </div>
          </div>
          {!current ? <div className="p-4"><WorkspaceLoading message="Loading temporary employees…" /></div> : null}
          {current?.error ? (
            <div className="space-y-2 p-4">
              <p role="alert" className="text-sm text-[var(--danger)]">{current.error}</p>
              <button type="button" className="overview-outline-action min-h-11" onClick={() => setAttempt((value) => value + 1)}>Retry</button>
            </div>
          ) : null}
          {current?.page?.items.length ? (
            <>
              <ul aria-label={status === 'active' ? 'Active temporary employees' : 'Archived temporary employees'}>
                {current.page.items.map((employee) => (
                  <DirectoryRow key={employee.id} employee={employee} companyName={companyName}
                    onView={() => setSelected(employee)} onAction={(action) => setDialog({ employee, action })} />
                ))}
              </ul>
              {current.page.total > perPage ? <div className="border-t border-[var(--line)] p-3 sm:p-4">
                <PaginationBar itemLabel="Temporary employees" page={current.page.page} perPage={perPage}
                  total={current.page.total} totalPages={Math.ceil(current.page.total / perPage)} onPageChange={setPage} />
              </div> : null}
            </>
          ) : current?.page ? <p role="status" className="p-4 text-sm text-[var(--muted)]">No {status} temporary employees in this company.</p> : null}
        </section>
      )}
      {dialog ? <TemporaryEmployeeAction employee={dialog.employee} action={dialog.action}
        onClose={() => setDialog(undefined)} onSaved={onSaved} /> : null}
    </>
  );
}

export default function TemporaryEmployeesPage() {
  const router = useRouter();
  const viewer = useCurrentUser();
  const { selectedCompany } = useCompanies();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  if (!canManageTasks(viewer?.roles)) return null;
  return (
    <main className="workspace-shell min-h-dvh lg:flex">
      <DashboardSidebar activeSection="employees" navItems={getWorkspaceNavItems()} open={sidebarOpen}
        onClose={() => setSidebarOpen(false)} onSelect={(section) => { setSidebarOpen(false); routeSection(router, section); }} />
      <div className="flex min-w-0 flex-1 flex-col">
        <DashboardTopbar title="Temporary employees" initials={viewer?.name.trim().charAt(0).toUpperCase() || 'T'}
          userEmail={viewer?.email} userName={viewer?.name} navigationOpen={sidebarOpen} onMenuOpen={() => setSidebarOpen(true)} />
        <div className="workspace-content space-y-3 sm:space-y-4">
          {selectedCompany ? <ScopedDirectory key={selectedCompany.id} companyId={selectedCompany.id}
            companyName={selectedCompany.name} admin={isAdminRole(viewer?.roles)} /> : <CompanyDataUnavailable />}
        </div>
      </div>
    </main>
  );
}
