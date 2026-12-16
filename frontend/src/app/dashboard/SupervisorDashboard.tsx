import { formatDateInIndia, formatTimeInIndia } from '../lib/date';
import type { SupervisorOverview } from './dashboard-overview';
import {
  dashboardGrid, DashboardGroup, DashboardSection, ProfileLink, TaskOverview, tasksHref, WorkLink,
} from './DashboardSections';

export function SupervisorDashboard({ data, companyId }: { data: SupervisorOverview; companyId: string }) {
  const { reporting, reviews, report } = data;
  const people = (rows: typeof reporting.submittedEmployees) => rows.map((person) => ({
    id: person.id, content: <ProfileLink companyId={companyId} {...person} />,
  }));
  const submissions = (rows: typeof reviews.awaiting) => rows.map((row) => ({
    id: row.id,
    content: <WorkLink title={row.title} detail={row.employeeName + ' · ' + formatDateInIndia(row.date)}
      href={tasksHref(companyId, { taskId: row.taskId })} />,
  }));
  const decisions = (rows: typeof report.pendingDecisions) => rows.map((row) => ({
    id: row.id,
    content: <WorkLink title={row.title} detail={formatDateInIndia(row.date)} href={tasksHref(companyId, { taskId: row.taskId })} />,
  }));

  return (
    <div className={dashboardGrid}>
      <DashboardSection title="Yesterday's Employee Reporting" icon="calendar-days" date={reporting.date}>
        <DashboardGroup label="Submitted daily update" empty="No daily updates were submitted." items={people(reporting.submittedEmployees)} />
        <DashboardGroup label="Missing daily update" empty="No missing daily updates." items={people(reporting.missingEmployees)} />
        <DashboardGroup label="No eligible tasks" empty="No employees were exempt from submission."
          items={people(reporting.noEligibleEmployees)} />
      </DashboardSection>
      <DashboardSection title="Pending Employee Reviews" icon="list-checks">
        <DashboardGroup label="Awaiting supervisor review" empty="No submissions awaiting review." items={submissions(reviews.awaiting)} />
        <DashboardGroup label="Rejected submissions" empty="No rejected submissions." items={submissions(reviews.rejected)} />
        <DashboardGroup label="Resubmitted for review" empty="No resubmitted work awaiting review." items={submissions(reviews.resubmitted)} />
      </DashboardSection>
      <DashboardSection title="Supervisor Report" icon="inbox" date={report.date}>
        <div className="py-2 text-sm">
          <h3 className="font-semibold">Submission status</h3>
          <WorkLink href={tasksHref(companyId, { view: 'active' }) + '#supervisor-daily-report'}
            title={report.submittedAt ? 'Submitted at ' + formatTimeInIndia(report.submittedAt) : 'Not submitted'}
            detail={report.followUpPending ? 'Additional work to submit' : undefined} />
        </div>
        <DashboardGroup label="Awaiting Admin decision" empty="No pending decisions." items={decisions(report.pendingDecisions)} />
        <DashboardGroup label="Returned by Admin" empty="No returned reports." items={decisions(report.returned)} />
      </DashboardSection>
      <TaskOverview tasks={data.tasks} companyId={companyId} temporaryAssignments={data.tasks.temporaryAssignments} />
    </div>
  );
}
