'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type MouseEvent } from 'react';
import { PlusIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { PaginationBar } from '../../components/PaginationBar';
import { WorkspaceLoading } from '../../components/WorkspaceLoading';
import { WorkspaceIcon } from '../../components/WorkspaceIcon';
import { showSuccessToast } from '../lib/customToast';
import { CompanyForm, organizationEditorHref } from './CompanyEditor';
import type { Company } from './company-types';
import { useCompanies } from './company-workspace';
import {
  subcategoryLabel,
  useOrganization,
  type OrganizationDepartment,
} from './organization-api';

const pageSizes = [5, 10, 25];

function DepartmentList({
  departments,
  label,
}: {
  departments: OrganizationDepartment[];
  label: string;
}) {
  return departments.length ? (
    <ul aria-label={label} className="mt-2 flex flex-wrap gap-1.5">
      {departments.map(({ id, name, active }) => (
        <li
          key={id}
          className="max-w-full rounded-md border border-[var(--line)] bg-[var(--surface-strong)] px-2 py-0.5 text-xs font-medium [overflow-wrap:anywhere]"
        >
          {name}
          {!active ? (
            <span className="text-[var(--muted)]"> · Inactive</span>
          ) : null}
        </li>
      ))}
    </ul>
  ) : (
    <p className="mt-1 text-xs text-[var(--muted)]">No departments</p>
  );
}

const groupList =
  'grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr))]';
const groupPanel =
  'min-w-0 rounded-lg border border-l-2 border-[var(--line)] border-l-[var(--workspace-primary)] bg-[var(--workspace-field-bg)] p-3';

function CompanyStructure({ companyId }: { companyId: string }) {
  const { result, refresh } = useOrganization(companyId);
  if (!result) {
    return <WorkspaceLoading message="Loading organization…" />;
  }
  if (!result.value) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p role="alert" className="min-w-0 [overflow-wrap:anywhere]">
          {result.error || 'Unable to load the organization.'}
        </p>
        <button
          type="button"
          className="overview-outline-action"
          onClick={refresh}
        >
          Try again
        </button>
      </div>
    );
  }

  const { allowsSubcategories, uncategorizedDepartments = [] } = result.value;
  const subcategories = allowsSubcategories === false ? [] : (result.value.subcategories ?? []);
  if (!subcategories.length && !uncategorizedDepartments.length) {
    return (
      <p className="text-sm text-[var(--muted)]">
        {allowsSubcategories === false ? 'No departments yet.' : 'No shops, sites or departments yet.'}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {subcategories.length ? (
        <section aria-label="Shop/Sites">
          <h3 className="mb-2 text-sm font-semibold">Shop/Sites</h3>
          <ul className={groupList}>
            {subcategories.map((subcategory) => (
              <li key={subcategory.id} className={groupPanel}>
                <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">
                  {subcategoryLabel(subcategory)}
                </h4>
                <DepartmentList
                  departments={subcategory.departments}
                  label={'Departments in ' + subcategory.name}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {uncategorizedDepartments.length ? (
        <section aria-label="Central Department">
          <h3 className="text-sm font-semibold">Central Department</h3>
          <DepartmentList
            departments={uncategorizedDepartments}
            label="Central departments"
          />
        </section>
      ) : null}
    </div>
  );
}

function CompanyStatus({ status }: { status: Company['status'] }) {
  return (
    <span
      className={`inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${
        status === 'active'
          ? 'bg-[var(--workspace-accent-soft)] text-[var(--workspace-primary)]'
          : 'bg-[var(--workspace-field-bg)] text-[var(--muted)]'
      }`}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {status === 'active' ? 'Active' : 'Inactive'}
    </span>
  );
}

function EditCompanyLink({ company }: { company: Company }) {
  return (
    <Link
      href={`/companies/${company.id}/edit`}
      aria-label={`Edit ${company.name}`}
      className="overview-outline-action workspace-compact-action shrink-0"
    >
      Edit
      <WorkspaceIcon name="arrow-up-right" className="size-3.5" />
    </Link>
  );
}

function CompanyCard({ company }: { company: Company }) {
  const heading = 'company-' + company.id;
  return (
    <article aria-labelledby={heading} className="workspace-panel min-w-0">
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 border-b border-[var(--line)] p-3 sm:gap-3 sm:p-4">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            aria-hidden="true"
            className="hidden size-10 shrink-0 place-items-center rounded-lg bg-[var(--workspace-accent-soft)] text-[var(--workspace-primary)] sm:grid"
          >
            <WorkspaceIcon name="building-2" className="size-5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h2
                id={heading}
                className="min-w-0 text-base font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-lg"
              >
                {company.name}
              </h2>
              <CompanyStatus status={company.status} />
            </div>
            {company.description ? (
              <p className="mt-1 text-sm text-[var(--muted)] [overflow-wrap:anywhere]">
                {company.description}
              </p>
            ) : null}
            {company.whatsappPrefix ? (
              <p className="mt-1 text-xs text-[var(--muted)] [overflow-wrap:anywhere]">
                WhatsApp prefix{' '}
                <span className="font-medium">{company.whatsappPrefix}:</span>
              </p>
            ) : null}
          </div>
        </div>
        <EditCompanyLink company={company} />
      </header>
      <div className="p-3 sm:p-4">
        <CompanyStructure companyId={company.id} />
      </div>
    </article>
  );
}

export default function CompaniesPage() {
  const router = useRouter();
  const { companies, saveCompany, loading, error, retry } = useCompanies();
  const [adding, setAdding] = useState(false);
  const [creating, setCreating] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(pageSizes[0]);
  const query = search.trim().toLowerCase();
  const results = query
    ? companies.filter(
        (company) =>
          company.status === query ||
          [company.name, company.description, ...company.departments].some(
            (value) => value.toLowerCase().includes(query),
          ),
      )
    : companies;
  const totalPages = Math.max(1, Math.ceil(results.length / perPage));
  const currentPage = Math.min(page, totalPages);
  const rows = results.slice(
    (currentPage - 1) * perPage,
    currentPage * perPage,
  );

  function openAddCompany(event: MouseEvent<HTMLButtonElement>) {
    opener.current = event.currentTarget;
    setAdding(true);
  }

  function closeAddCompany() {
    if (!creating) dialog.current?.close();
  }

  return (
    <>
      <section className="grid min-w-0 gap-3" aria-label="Company directory">
        <div className="workspace-panel flex items-center justify-between gap-2 p-3 sm:px-4">
          <label className="relative block min-w-0 max-w-md flex-1">
            <span className="sr-only">Search companies</span>
            <MagnifyingGlassIcon
              aria-hidden="true"
              className="pointer-events-none absolute top-3.5 left-3.5 size-4 text-[var(--muted)]"
            />
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
              placeholder="Find a company"
              className="workspace-field h-11 w-full rounded-lg border pr-3 pl-10 text-base placeholder:text-[var(--muted)] sm:text-sm"
            />
          </label>
          <button
            ref={addButton}
            type="button"
            aria-haspopup="dialog"
            onClick={openAddCompany}
            className="workspace-primary workspace-compact-action"
            title="Add Company"
          >
            <PlusIcon aria-hidden="true" className="size-4" />
            <span>
              Add<span className="sr-only sm:not-sr-only"> Company</span>
            </span>
          </button>
        </div>

        {loading ? (
          <WorkspaceLoading message="Loading companies…" />
        ) : error ? (
          <div className="workspace-panel space-y-2 p-5">
            <p role="alert">{error}</p>
            <button
              type="button"
              className="overview-outline-action"
              onClick={retry}
            >
              Try again
            </button>
          </div>
        ) : rows.length ? (
          <>
            <ul aria-label="Companies" className="grid min-w-0 gap-3">
              {rows.map((company) => (
                <li key={company.id} className="min-w-0">
                  <CompanyCard company={company} />
                </li>
              ))}
            </ul>

            <div className="workspace-panel p-3 sm:px-4">
              <PaginationBar
                itemLabel="Companies"
                page={currentPage}
                perPage={perPage}
                total={results.length}
                totalPages={totalPages}
                pageSizeOptions={pageSizes}
                onPageChange={setPage}
                onPerPageChange={(size) => {
                  setPerPage(size);
                  setPage(1);
                }}
              />
            </div>
          </>
        ) : (
          <div className="workspace-panel flex min-h-56 flex-col items-center justify-center gap-2 p-5 text-center">
            <span className="overview-metric-icon" data-emphasized="true">
              <WorkspaceIcon name="building-2" className="size-4" />
            </span>
            <p className="font-semibold">
              {query ? 'No matching companies' : 'No companies yet'}
            </p>
            {query ? (
              <button
                type="button"
                className="overview-text-action"
                onClick={() => setSearch('')}
              >
                Clear search
              </button>
            ) : (
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={openAddCompany}
                className="overview-text-action"
              >
                Add Company
              </button>
            )}
          </div>
        )}
      </section>
      {adding && (
        <dialog
          ref={(element) => {
            dialog.current = element;
            if (element && !element.open) {
              element.showModal();
              element.querySelector<HTMLInputElement>('#company-name')?.focus();
            }
          }}
          onClose={() => {
            setAdding(false);
            (opener.current?.isConnected
              ? opener.current
              : addButton.current
            )?.focus();
          }}
          onCancel={(event) => {
            if (creating) event.preventDefault();
          }}
          aria-labelledby="add-company-title"
          className="workspace-popover fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto overscroll-contain scroll-pt-20 scroll-pb-20 backdrop:bg-slate-950/40"
        >
          <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-[var(--line)] bg-[var(--surface-strong)] px-4 py-3 sm:px-6">
            <span className="overview-metric-icon" data-emphasized="true">
              <WorkspaceIcon name="building-2" className="size-[18px]" />
            </span>
            <h2
              id="add-company-title"
              className="flex-1 text-lg font-semibold tracking-tight"
            >
              Add Company
            </h2>
            <button
              type="button"
              className="workspace-icon-button"
              aria-label="Close Add Company"
              disabled={creating}
              onClick={closeAddCompany}
            >
              <WorkspaceIcon name="x" className="size-4" />
            </button>
          </header>
          <CompanyForm
            onCancel={closeAddCompany}
            onSave={async (draft) => {
              setCreating(true);
              try {
                const saved = await saveCompany(draft);
                setSearch('');
                setPage(1);
                dialog.current?.close();
                showSuccessToast('Success', 'Company added.');
                if (saved.status === 'active')
                  router.push(organizationEditorHref(saved.id));
              } finally {
                setCreating(false);
              }
            }}
          />
        </dialog>
      )}
    </>
  );
}
