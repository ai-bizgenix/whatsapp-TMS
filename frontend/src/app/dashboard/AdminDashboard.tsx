import Link from 'next/link';
import { formatDateInIndia } from '../lib/date';
import { teamDirectoryHref } from '../employees/team-directory';
import type { AdminOverview } from './dashboard-overview';
import {
  dashboardGrid, DashboardGroup, DashboardSection, MetricList, ProfileLink, TaskOverview, tasksHref, WorkLink,
} from './DashboardSections';

function DepartmentEmployees({ department, companyId }: {
  department: AdminOverview['reporting']['missingDepartments'][number];
  companyId: string;
}) {
  const names = (
    <ul aria-label={'Missing updates in ' + department.name} className="flex flex-wrap gap-x-3">
      {department.employees.map((person) => <li key={person.id}><ProfileLink companyId={companyId} {...person} /></li>)}
    </ul>
  );
  return (
    <>
      <span className="font-medium text-[var(--text)]">{department.name}</span>
      {department.employees.length <= 3 ? names : (
        <details>
          <summary className="w-fit cursor-pointer rounded-sm py-3 font-semibold text-[var(--workspace-primary)] focus-visible:outline-2 sm:py-1.5">
            {department.employees.length} employees<span className="sr-only"> in {department.name} with missing daily updates</span>
          </summary>
          {names}
        </details>
      )}
    </>
  );
}

export function AdminDashboard({ data, companyId }: { data: AdminOverview; companyId: string }) {
  const { reporting, pending, repeat } = data;
  const supervisors = (people: typeof reporting.submittedSupervisors) => people.map((person) => ({
    id: person.id,
    content: person.employeeId
      ? <ProfileLink companyId={companyId} id={person.employeeId} name={person.name} />
      : <Link href={teamDirectoryHref(companyId, 'SUPERVISOR')} className="inline-flex min-h-11 items-center rounded-sm font-semibold text-[var(--workspace-primary)] hover:underline sm:min-h-8">{person.name}</Link>,
  }));
  const reports = (rows: typeof pending.awaitingReview) => rows.map((row) => ({
    id: row.id,
    content: <WorkLink title={row.title} detail={row.supervisorName + ' · ' + formatDateInIndia(row.date)}
      href={tasksHref(companyId, { taskId: row.taskId })} />,
  }));

  return (
    <div className={dashboardGrid}>
      <DashboardSection title="Yesterday's Reporting" icon="calendar-days" date={reporting.date}>
        <DashboardGroup label="Supervisors who submitted" empty="No supervisor reports were submitted." items={supervisors(reporting.submittedSupervisors)} />
        <DashboardGroup label="Supervisors who did not submit" empty="No missing supervisor reports." items={supervisors(reporting.missingSupervisors)} />
        <DashboardGroup label="Departments with missing daily updates" empty="No departments have missing daily updates."
          items={reporting.missingDepartments.map((dept) => ({
            id: dept.id,
            content: <DepartmentEmployees companyId={companyId} department={dept} />,
          }))} />
      </DashboardSection>
      <DashboardSection title="Pending Actions" icon="inbox">
        <DashboardGroup label="Supervisor reports awaiting review" empty="No reports awaiting review." items={reports(pending.awaitingReview)} />
        <DashboardGroup label="Reschedule requests awaiting decision" empty="No reschedule requests awaiting a decision."
          items={pending.reschedules.map((row) => ({
            id: row.id,
            content: <WorkLink title={row.title} href={tasksHref(companyId, { view: 'freeze', requestId: row.id })} />,
          }))} />
        <DashboardGroup label="Reports returned to supervisor" empty="No reports awaiting supervisor action." items={reports(pending.returned)} />
      </DashboardSection>
      <TaskOverview tasks={data.tasks} companyId={companyId} />
      <DashboardSection title="Repeat Tasks" icon="folder-clock" action={{ href: '/tasks/repeat', label: 'View schedules' }}>
        <MetricList rows={[
          { label: 'Active schedules', value: repeat.active },
          { label: 'Paused schedules', value: repeat.paused },
        ]} />
      </DashboardSection>
    </div>
  );
}
