'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { DashboardSidebar, DashboardTopbar } from '../../components/DashboardShell';
import { useCurrentUser } from '../../components/SessionBoundary';
import { isAdminRole } from '../lib/roles.mjs';
import { getWorkspaceNavItems, routeSection } from '../lib/workspace';
import { AdminDashboard } from './AdminDashboard';
import { SupervisorDashboard } from './SupervisorDashboard';
import type { SectionKey } from './types';

export default function DashboardPage() {
  const router = useRouter();
  const employee = useCurrentUser();
  const admin = isAdminRole(employee?.roles);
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
        {admin ? <AdminDashboard /> : employee ? <SupervisorDashboard supervisorId={employee.id} /> : null}
      </div>
    </main>
  );
}
