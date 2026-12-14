'use client';

import { useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { DashboardSidebar, DashboardTopbar } from '../../components/DashboardShell';
import { useCurrentUser } from '../../components/SessionBoundary';
import { isAdminRole } from '../lib/roles.mjs';
import { getWorkspaceNavItems, routeSection } from '../lib/workspace';

export function CompaniesWorkspace({
  children,
  section = 'companies',
  pageTitle,
}: {
  children: ReactNode;
  section?: 'companies' | 'employees';
  pageTitle?: string;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const user = useCurrentUser();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const title = pageTitle ??
    (pathname === '/companies/new'
        ? 'Add Company'
        : pathname.endsWith('/edit')
          ? 'Edit Company'
          : 'Companies');
  const canManage = isAdminRole(user?.roles);
  const editingCompany = pathname.startsWith('/companies/') && pathname.endsWith('/edit');

  return (
    <main className="workspace-shell min-h-dvh lg:flex">
      <DashboardSidebar
        activeSection={section}
        navItems={getWorkspaceNavItems()}
        onClose={() => setSidebarOpen(false)}
        onSelect={(section) => {
          setSidebarOpen(false);
          routeSection(router, section);
        }}
        open={sidebarOpen}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <DashboardTopbar
          title={title}
          initials={user?.name.charAt(0).toUpperCase() || 'A'}
          navigationOpen={sidebarOpen}
          onMenuOpen={() => setSidebarOpen(true)}
        />
        <div className={`workspace-content space-y-5 ${editingCompany ? '[@media(max-height:30rem)]:py-2!' : ''}`}>
          {canManage ? (
            children
          ) : user ? (
            <section className="workspace-panel p-5 sm:p-6">
              <p className="text-[var(--muted)]">
                This page is available to workspace owners.
              </p>
            </section>
          ) : (
            <p role="status" className="text-sm text-[var(--muted)]">
              Loading workspace…
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
