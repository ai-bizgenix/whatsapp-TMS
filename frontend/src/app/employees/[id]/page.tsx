'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { PencilSquareIcon } from '@heroicons/react/24/outline';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { api, getToken, isAuthenticationFailure } from '../../lib/api';
import { clearAuth } from '../../lib/auth';
import { useLatestRequest } from '../../lib/useLatestRequest';
import { loadEmployeeDetailRequests } from '../../lib/employee-detail-requests';
import { departmentPlacementLabel } from '../../lib/employee-departments.mjs';
import { useCurrentUser } from '../../../components/SessionBoundary';
import { getWorkspaceNavItems, routeSection } from '../../lib/workspace';
import { getWorkspaceRoles, isAdminRole } from '../../lib/roles.mjs';
import { DashboardSidebar, DashboardTopbar } from '../../../components/DashboardShell';
import { WorkspaceLoading } from '../../../components/WorkspaceLoading';
import { WorkspacePageHeader } from '../../../components/WorkspacePageHeader';
import type { Employee, SectionKey, Task } from '../../dashboard/types';
import { taskShopLabel, useOrganization, type Organization } from '../../companies/organization-api';
import { ArrowLeftIcon } from '@heroicons/react/24/outline';
import { taskStatusLabels } from '../../tasks/task-presentation';
import { teamDirectoryHref } from '../team-directory';
import { RoleBadge, WhatsAppVerificationBadge } from '../TeamBadges';

function EmptyState({ message }: { message: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 bg-[var(--workspace-field-bg)] px-4 py-8 text-center text-sm text-[var(--muted)]">
      {message}
    </div>
  );
}

function formatDate(value: string) {
  return new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

const TASK_PREVIEW_LIMIT = 5;
const summaryCard = 'min-w-0 rounded-2xl border border-slate-200 bg-[var(--workspace-field-bg)] p-2.5 sm:p-4';
const summaryLabel = 'text-xs uppercase tracking-wide text-slate-500 sm:tracking-[0.25em]';

function TaskList({ emptyMessage, tasks, organization }: { emptyMessage: string; tasks: Task[]; organization?: Organization }) {
  const visibleTasks = tasks.slice(0, TASK_PREVIEW_LIMIT);

  return (
    <div className="mt-4 max-h-[620px] space-y-3 overflow-y-auto pr-1">
      {visibleTasks.length ? (
        visibleTasks.map((task) => {
          const shop = taskShopLabel(organization, task.shopId);
          return (
            <article key={task.id} className="rounded-2xl border border-slate-200 bg-[var(--workspace-field-bg)] p-4">
              <p className="font-semibold text-slate-900">{task.title}</p>
              <p className="mt-0.5 text-xs text-slate-500 [overflow-wrap:anywhere]">Reference ID: {task.referenceId}</p>
              {shop ? <p className="mt-0.5 text-xs text-slate-500 [overflow-wrap:anywhere]">Shop: {shop}</p> : null}
              {task.departmentName ? <p className="mt-0.5 text-xs text-slate-500 [overflow-wrap:anywhere]">Department: {task.departmentName}</p> : null}
              <p className="mt-1 text-sm text-slate-600">
                {task.description || 'No description provided.'}
              </p>
              <p className="mt-2 text-xs text-slate-500">
                Status: {taskStatusLabels[task.status]} | {task.dueDate ? `Due: ${formatDate(task.dueDate)}` : 'No deadline'}
              </p>
            </article>
          );
        })
      ) : (
        <EmptyState message={emptyMessage} />
      )}
      {tasks.length > TASK_PREVIEW_LIMIT ? (
        <p className="text-center text-xs font-medium text-slate-500">
          Showing latest {TASK_PREVIEW_LIMIT} of {tasks.length} tasks.
        </p>
      ) : null}
    </div>
  );
}

function EmployeeView({ employeeId, companyId, teamCompany }: { employeeId: string; companyId?: string; teamCompany?: string }) {
  const router = useRouter();
  const editParams = new URLSearchParams();
  if (companyId) editParams.set('company', companyId);
  if (teamCompany === 'all') editParams.set('team', 'all');
  const me = useCurrentUser();
  const [employee, setEmployee] = useState<Employee | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const organization = useOrganization(employee?.companyId, true).result?.value;

  const pageRequests = useLatestRequest();

  const loadData = useCallback(async () => {
    const request = pageRequests.begin();
    if (!employeeId) {
      return;
    }

    setError('');
    try {
      const [employeeData, taskData] = await loadEmployeeDetailRequests(
        api,
        employeeId,
        request.signal,
        companyId,
      );
      if (!request.isCurrent()) return;
      setTasks(taskData);
      const currentEmployee = employeeData.find((item) => item.id === employeeId) || null;
      setEmployee(currentEmployee);
      if (!currentEmployee) {
        setError('Employee not found.');
      }
    } catch (loadError) {
      if (!request.isCurrent()) return;
      const message =
        loadError instanceof Error ? loadError.message : 'Unable to load employee details.';
      setError(message);
      if (isAuthenticationFailure(loadError)) {
        clearAuth();
        router.replace('/auth/login');
      }
    }
  }, [companyId, employeeId, router, pageRequests]);

  useEffect(() => {
    if (!getToken()) {
      router.replace('/auth/login');
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadData();
  }, [loadData, router]);

  const navItems = getWorkspaceNavItems();
  const initials = me?.name?.trim()?.charAt(0)?.toUpperCase() || 'A';

  const employeeTasks = useMemo(() => {
    if (!employee) {
      return [];
    }
    return tasks.filter((task) => task.assignedEmployeeIds.includes(employee.id));
  }, [employee, tasks]);

  const taskBuckets = useMemo(() => {
    const ongoing: Task[] = [];
    const completed: Task[] = [];

    for (const task of employeeTasks) {
      if (task.status === 'COMPLETED') {
        completed.push(task);
      } else {
        ongoing.push(task);
      }
    }

    return { ongoing, completed };
  }, [employeeTasks]);
  const ongoingTasks = taskBuckets.ongoing;
  const completedTasks = taskBuckets.completed;
  const roles = getWorkspaceRoles(employee?.roles ?? []);
  const editLabel = roles.includes('SUPERVISOR') ? 'Edit Supervisor' : 'Edit Employee';
  const canViewContact = isAdminRole(me?.roles);

  function handleSection(section: SectionKey) {
    setSidebarOpen(false);
    routeSection(router, section);
  }

  return (
    <main className="workspace-shell min-h-dvh lg:flex">
      <DashboardSidebar
        activeSection="employees"
        navItems={navItems}
        onClose={() => setSidebarOpen(false)}
        onSelect={handleSection}
        open={sidebarOpen}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <DashboardTopbar title={employee?.name || 'Employee Details'}
          initials={initials}
          userEmail={me?.email ?? ''}
          userName={me?.name ?? 'Account'}
          onMenuOpen={() => setSidebarOpen(true)}
          navigationOpen={sidebarOpen}
        />
        <section className="workspace-content space-y-5">
          <section className="workspace-panel space-y-5 p-4 sm:p-5" aria-label="Employee details">
            <WorkspacePageHeader
              heading={employee?.id === employeeId ? (
                <h2 className="flex flex-wrap gap-1.5">
                  {roles.length ? roles.map((role) => <RoleBadge key={role} role={role} prominent />) : 'Unassigned'}
                </h2>
              ) : null}
              backLink={
                <Link href={teamDirectoryHref(teamCompany)} className="overview-text-action workspace-compact-action" title="Back to Employees">
                  <ArrowLeftIcon aria-hidden="true" className="size-4" />
                  <span className="sr-only lg:not-sr-only">Back to Employees</span>
                </Link>
              }
              actions={employee?.id === employeeId && employeeId && canViewContact ? (
                <Link
                  href={`/employees/${encodeURIComponent(employeeId)}/edit` + (editParams.size ? '?' + editParams.toString() : '')}
                  className="workspace-primary workspace-compact-action"
                  title={editLabel}
                >
                  <PencilSquareIcon aria-hidden="true" className="size-4" />
                  <span className="sr-only lg:not-sr-only">{editLabel}</span>
                </Link>
              ) : null}
            />
            {error ? (
              <p role="alert" className="text-sm text-[var(--danger)]">
                {error}
              </p>
            ) : null}
            {(!employee || employee.id !== employeeId) && !error ? (
              <WorkspaceLoading message="Loading employee details…" />
            ) : null}
            {employee && employee.id === employeeId ? (
              <section
                className="rounded-xl border border-[var(--line)] p-4"
                aria-labelledby="employee-company-assignment"
              >
                <h2 id="employee-company-assignment" className="text-sm font-semibold">
                  Company assignment
                </h2>
                <dl className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="text-sm text-[var(--muted)]">Company</dt>
                    <dd className="font-medium [overflow-wrap:anywhere]">{employee.companyName}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-sm text-[var(--muted)]">Department</dt>
                    <dd className="font-medium [overflow-wrap:anywhere]">
                      {!employee.organizationAssignments?.length ? employee.department || 'Unassigned' : null}
                      {employee.organizationAssignments?.length ? (
                        <ul className="mt-1 text-sm text-[var(--muted)]">
                          {employee.organizationAssignments.map((placement) => <li key={placement.departmentId}>
                            {departmentPlacementLabel(placement)}{placement.active ? '' : ' (Inactive)'}
                          </li>)}
                        </ul>
                      ) : null}
                    </dd>
                  </div>
                </dl>
              </section>
            ) : null}

            <section aria-label="Profile summary" className={`grid grid-cols-2 gap-2 sm:gap-4 md:grid-cols-3 ${canViewContact ? 'min-[87.5rem]:grid-cols-5' : ''}`}>
              {canViewContact && employee?.id === employeeId ? (
                <>
                  <div className={summaryCard}>
                    <p className={summaryLabel}>
                      WhatsApp Number
                    </p>
                    <p className="mt-2 text-sm font-semibold text-slate-950 [overflow-wrap:anywhere] sm:text-lg">
                      {employee.phone || 'Not added'}
                    </p>
                  </div>
                  <div className={summaryCard}>
                    <h3 className="text-xs uppercase tracking-wide text-slate-500">
                      WhatsApp Verification
                    </h3>
                    <p className="mt-2">
                      <WhatsAppVerificationBadge hasNumber={Boolean(employee.phone)} verified={employee.whatsappVerified} />
                    </p>
                  </div>
                </>
              ) : null}
              <div className={summaryCard}>
                <p className={summaryLabel}>Total Tasks</p>
                <p className="mt-2 text-lg font-semibold text-slate-950">{employeeTasks.length}</p>
              </div>
              <div className={summaryCard}>
                <p className={summaryLabel}>Ongoing Tasks</p>
                <p className="mt-2 text-lg font-semibold text-slate-950">{ongoingTasks.length}</p>
              </div>
              <div className={summaryCard}>
                <p className={summaryLabel}>
                  Completed Tasks
                </p>
                <p className="mt-2 text-lg font-semibold text-slate-950">{completedTasks.length}</p>
              </div>
            </section>

            <div className="space-y-5">
              <section className="rounded-xl border border-[var(--line)] p-4 sm:p-5">
                <h2 className="text-base font-semibold">Tasks by status</h2>

                <div className="mt-5 grid gap-4 xl:grid-cols-2">
                  <div className="rounded-2xl border border-slate-200 bg-[var(--surface-strong)] p-4">
                    <h3 className="text-sm font-semibold uppercase tracking-[0.2em] text-slate-500">
                      Ongoing Tasks
                    </h3>
                    <TaskList
                      emptyMessage="No ongoing tasks for this employee."
                      organization={organization}
                      tasks={ongoingTasks}
                    />
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-[var(--surface-strong)] p-4">
                    <h3 className="text-sm font-semibold uppercase tracking-[0.2em] text-slate-500">
                      Completed Tasks
                    </h3>
                    <TaskList
                      emptyMessage="No completed tasks for this employee."
                      organization={organization}
                      tasks={completedTasks}
                    />
                  </div>
                </div>
              </section>
            </div>
          </section>
        </section>
      </div>
    </main>
  );
}

function ScopedEmployeeView() {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const companyId = searchParams.get('company') ?? undefined;
  const teamCompany = searchParams.get('team') === 'all' ? 'all' : companyId;
  return <EmployeeView key={id + ':' + (companyId ?? '')} employeeId={id} companyId={companyId} teamCompany={teamCompany} />;
}

export default function EmployeeViewPage() {
  return <Suspense fallback={<WorkspaceLoading message="Loading employee..." />}>
    <ScopedEmployeeView />
  </Suspense>;
}
