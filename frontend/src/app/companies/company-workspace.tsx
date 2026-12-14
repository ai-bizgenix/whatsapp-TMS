'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { api, requestSession } from '../lib/api';
import { getSessionIdentity } from '../lib/auth';
import { setCompanyId } from '../lib/company-selection';
import type { SessionUser } from '../lib/session-store';
import type { Company, CompanyDraft } from './company-types';

type Workspace = {
  companies: readonly Company[];
  selectedCompany: Company | undefined;
  canLoadCompanyData: boolean;
  selectCompany: (id: string) => void;
  saveCompany: (draft: CompanyDraft, id?: string) => Promise<Company>;
  loading: boolean;
  error: string;
  retry: () => void;
};
const empty: readonly Company[] = [];
const CompaniesContext = createContext<Workspace>({
  companies: empty,
  selectedCompany: undefined,
  canLoadCompanyData: true,
  selectCompany: () => {},
  loading: false,
  error: '',
  retry: () => {},
  saveCompany: async () => {
    throw new Error('Sign in as an Owner.');
  },
});

export function useCompanies() {
  return useContext(CompaniesContext);
}

export function MemberCompanies({ children, user }: { children: ReactNode; user: SessionUser }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const companies: Company[] = (user.memberships ?? []).map((membership) => ({
    id: membership.companyId, name: membership.companyName, status: 'active',
    description: '', departments: [], whatsappPrefix: '',
  }));
  const selectedCompany = companies.find(({ id }) => id === user.companyId);

  async function switchCompany(companyId: string) {
    if (loading || companyId === user.companyId || !companies.some(({ id }) => id === companyId)) return;
    setLoading(true);
    setError('');
    try {
      await requestSession(companyId);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to switch companies.');
    } finally {
      setLoading(false);
    }
  }

  return <CompaniesContext.Provider value={{ companies, selectedCompany, loading, error,
    canLoadCompanyData: !!selectedCompany, selectCompany: (id) => { void switchCompany(id); },
    retry: () => setError(''), saveCompany: async () => { throw new Error('Sign in as an Owner.'); },
  }}>{children}</CompaniesContext.Provider>;
}

export function CompanyDataUnavailable() {
  const { loading, error, retry } = useCompanies();
  return (
    <div className="workspace-panel flex flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-5">
      <p role={error ? 'alert' : 'status'} className="text-sm text-[var(--muted)]">
        {loading ? 'Loading companies…' : error || 'No active company selected.'}
      </p>
      {error ? (
        <button type="button" onClick={retry} className="overview-outline-action">
          Try again
        </button>
      ) : null}
    </div>
  );
}

const workspacePages = new Set([
  '/dashboard',
  '/assistance',
  '/tasks',
  '/tasks/repeat',
  '/employees',
  '/activity',
]);

export function OwnerCompanies({ children, session }: { children: ReactNode; session: string }) {
  const pathname = usePathname();
  const [companies, setCompanies] = useState<readonly Company[]>(empty);
  const [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  const updateSelection = useCallback(
    (id: string) => {
      if (session !== getSessionIdentity()) return;
      setCompanyId(session, id);
      setSelected(id);
    },
    [session],
  );

  useEffect(() => {
    const signal = new AbortController();
    void api<Company[]>('/companies', { signal: signal.signal }).then(
      (rows) => {
        if (signal.signal.aborted) return;
        setCompanies(rows);
        updateSelection(rows.find((company) => company.status === 'active')?.id ?? '');
        setLoading(false);
      },
      (failure: unknown) => {
        if (signal.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : 'Unable to load companies.');
        setLoading(false);
      },
    );
    return () => signal.abort();
  }, [attempt, updateSelection]);

  function retry() {
    setLoading(true);
    setError('');
    setAttempt((value) => value + 1);
  }

  async function saveCompany(draft: CompanyDraft, id?: string) {
    const saved = await api<Company>(id ? '/companies/' + encodeURIComponent(id) : '/companies', {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify(draft),
    });
    if (session !== getSessionIdentity()) throw new Error('Your session changed.');
    const rows = [...companies.filter((company) => company.id !== saved.id), saved].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    setCompanies(rows);
    if (!selected || (saved.id === selected && saved.status === 'inactive')) {
      updateSelection(rows.find((company) => company.status === 'active')?.id ?? '');
    }
    return saved;
  }

  const selectedCompany = companies.find(
    (company) => company.id === selected && company.status === 'active',
  );
  const freeRoute =
    pathname === '/' ||
    pathname === '/auth/login' ||
    pathname === '/daily-reports' ||
    pathname === '/my-account' ||
    pathname === '/owners' ||
    pathname.startsWith('/owners/') ||
    pathname.startsWith('/companies');
  const workspaceKey = freeRoute ? 'unscoped' : pathname === '/tasks/new' ? pathname : selected;
  return (
    <CompaniesContext.Provider
      value={{
        companies,
        selectedCompany,
        canLoadCompanyData: Boolean(selectedCompany),
        saveCompany,
        loading,
        error,
        retry,
        selectCompany: (id) => {
          if (companies.some((company) => company.id === id && company.status === 'active'))
            updateSelection(id);
        },
      }}
    >
      {freeRoute || workspacePages.has(pathname) || selectedCompany ? (
        <div key={workspaceKey}>{children}</div>
      ) : (
        <main className="workspace-content">
          <CompanyDataUnavailable />
        </main>
      )}
    </CompaniesContext.Provider>
  );
}
