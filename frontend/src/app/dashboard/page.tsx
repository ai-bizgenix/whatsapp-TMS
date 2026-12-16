'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CompanyPicker } from '../../components/CompanyPicker';
import { DashboardSidebar, DashboardTopbar } from '../../components/DashboardShell';
import { useCurrentUser } from '../../components/SessionBoundary';
import { WorkspaceLoading } from '../../components/WorkspaceLoading';
import { CompanyDataUnavailable, useCompanies } from '../companies/company-workspace';
import { api } from '../lib/api';
import { isAdminRole, isSupervisorRole } from '../lib/roles.mjs';
import { useLatestRequest } from '../lib/useLatestRequest';
import { getWorkspaceNavItems, routeSection } from '../lib/workspace';
import { AdminDashboard } from './AdminDashboard';
import { SupervisorDashboard } from './SupervisorDashboard';
import type { DashboardOverview } from './dashboard-overview';
import type { SectionKey } from './types';

function CompanyDashboard({ companyId, role }: { companyId: string; role: DashboardOverview['role'] }) {
  const requests = useLatestRequest();
  const [data, setData] = useState<DashboardOverview>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const request = requests.begin();
    void api<DashboardOverview>('/dashboard/overview', {
      headers: { 'x-company-id': companyId },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
    }).then((result) => {
      if (!request.isCurrent()) return;
      if (result.companyId === companyId && result.role === role) setData(result);
      else setError(true);
    }).catch(() => { if (request.isCurrent()) setError(true); });
    return request.cancel;
  }, [attempt, companyId, requests, role]);

  if (error) return (
    <div className="workspace-panel flex flex-wrap items-center justify-between gap-2 px-4 py-3">
      <p role="alert">Unable to load this dashboard.</p>
      <button type="button" className="overview-outline-action" onClick={() => {
        setError(false);
        setAttempt((previous) => previous + 1);
      }}>Try again</button>
    </div>
  );
  if (!data) return <WorkspaceLoading message="Loading dashboard…" />;
  return data.role === 'ADMIN'
    ? <AdminDashboard data={data} companyId={companyId} />
    : <SupervisorDashboard data={data} companyId={companyId} />;
}

export default function DashboardPage() {
  const router = useRouter();
  const employee = useCurrentUser();
  const { selectedCompany, loading, error } = useCompanies();
  const role = isAdminRole(employee?.roles) ? 'ADMIN' : isSupervisorRole(employee?.roles) ? 'SUPERVISOR' : null;
  const [sidebarOpen, setSidebarOpen] = useState(false);

  function handleSection(section: SectionKey) {
    setSidebarOpen(false);
    routeSection(router, section);
  }

  return (
    <main className="workspace-shell min-h-dvh lg:flex">
      <DashboardSidebar
        activeSection="overview"
        navItems={getWorkspaceNavItems()}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onSelect={handleSection}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <DashboardTopbar title="Dashboard"
          initials={employee?.name.charAt(0).toUpperCase() || 'A'}
          userEmail={employee?.email}
          userName={employee?.name}
          navigationOpen={sidebarOpen}
          onMenuOpen={() => setSidebarOpen(true)}
        />
        <div className="workspace-content space-y-3">
          {role === 'ADMIN' && selectedCompany && <CompanyPicker compact />}
          {loading || error || !selectedCompany ? <CompanyDataUnavailable /> : role && (
            <CompanyDashboard key={role + selectedCompany.id} role={role} companyId={selectedCompany.id} />
          )}
        </div>
      </div>
    </main>
  );
}
