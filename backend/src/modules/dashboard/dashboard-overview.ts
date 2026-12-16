import type { EntityManager } from 'typeorm';
import type { Actor, WorkScope } from '../core/core.service';
import { readHierarchy, readHierarchyItems } from '../task/task-hierarchy';
import { supervisorAccess } from '../task/task-reschedule-routing';
import {
  effectiveAssignmentDue,
  unfrozenAssignment,
} from '../task/task-reschedule-visibility';
import { temporaryAssignmentSupervisor } from '../task/task-visibility';
import {
  readAdminReporting,
  readSupervisorReporting,
} from './dashboard-reporting';

type Item = Awaited<ReturnType<typeof readHierarchyItems>>[number];
type TaskLink = { id: string; taskId: string; title: string };
type ReportLink = TaskLink & { date: string; supervisorName: string };
type ReviewLink = TaskLink & { date: string; employeeName: string };

async function taskTotals(
  manager: EntityManager,
  actor: Actor,
  scope: WorkScope,
) {
  const supervisor = actor.role === 'SUPERVISOR';
  const assignmentScope = supervisor
    ? `AND ${supervisorAccess('$3', '$2', 'a', 't', null)}
       AND (a.temporary_employee_id IS NULL OR
         ${temporaryAssignmentSupervisor('a', 't', { includeTemporaryHandoff: true })} = $4::uuid)`
    : '';
  const [totals] = await manager.query<
    {
      inProgress: number;
      completed: number;
      overdue: number;
      temporaryAssignments: number;
    }[]
  >(
    `WITH visible_tasks AS (
      SELECT t.status, COALESCE(work.due_at,t.due_at) AS due_at, work.temporary_count
      FROM public.tasks t CROSS JOIN LATERAL (
        SELECT count(*) AS assigned,
          bool_or(a.status = 'IN_PROGRESS') AS unfinished,
          bool_or(a.status = 'IN_PROGRESS' AND ${unfrozenAssignment('a')}) AS actionable,
          min(${effectiveAssignmentDue('a', 't')}) FILTER (WHERE a.status = 'IN_PROGRESS' AND ${unfrozenAssignment('a')}) AS due_at,
          count(*) FILTER (WHERE a.temporary_employee_id IS NOT NULL AND ${unfrozenAssignment('a')}) AS temporary_count
        FROM public.task_assignments a WHERE a.company_id = t.company_id AND a.task_id = t.id
          AND a.unassigned_at IS NULL ${assignmentScope}
      ) work
      WHERE t.company_id = $1 AND t.deleted_at IS NULL
        ${supervisor ? 'AND work.assigned > 0' : ''}
        AND (t.status = 'COMPLETED' OR work.unfinished IS DISTINCT FROM true OR work.actionable)
    ) SELECT count(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS "inProgress",
      count(*) FILTER (WHERE status = 'COMPLETED')::int AS completed,
      count(*) FILTER (WHERE status = 'IN_PROGRESS' AND due_at < now())::int AS overdue,
      COALESCE(sum(temporary_count),0)::int AS "temporaryAssignments" FROM visible_tasks`,
    supervisor
      ? [
          scope.companyId,
          scope.supervisorDepartmentIds ?? [],
          scope.employeeId,
          actor.id,
        ]
      : [scope.companyId],
  );
  return totals;
}

async function reportLinks(
  manager: EntityManager,
  company: string,
  items: Item[],
) {
  const pending = new Map<string, Item>();
  const returned = new Map<string, Item>();
  for (const item of items) {
    if (!item.active || !item.supervisorReportId) continue;
    if (item.stage === 'ADMIN_REVIEW')
      pending.set(item.supervisorReportId, item);
    if (item.stage === 'SUPERVISOR_REWORK')
      returned.set(item.supervisorReportId, item);
  }
  const reportIds = [...new Set([...pending.keys(), ...returned.keys()])];
  const result: { awaitingReview: ReportLink[]; returned: ReportLink[] } = {
    awaitingReview: [],
    returned: [],
  };
  if (!reportIds.length) return result;
  const reports = await manager.query<
    { id: string; date: string; supervisorName: string }[]
  >(
    `SELECT r.id, to_char(r.local_date,'YYYY-MM-DD') AS date,
       COALESCE(e.name,u.display_name) AS "supervisorName"
     FROM public.supervisor_task_reports r JOIN public.users u ON u.id = r.supervisor_user_id
     JOIN public.company_memberships m ON m.company_id = r.company_id AND m.user_id = u.id
     LEFT JOIN public.employees e ON e.company_id = m.company_id AND e.id = m.employee_id
     WHERE r.company_id = $1 AND r.id = ANY($2::uuid[]) ORDER BY r.local_date DESC, r.submitted_at DESC, r.id`,
    [company, reportIds],
  );
  for (const report of reports) {
    const awaiting = pending.get(report.id);
    const rework = returned.get(report.id);
    if (awaiting)
      result.awaitingReview.push({
        ...report,
        taskId: awaiting.taskId,
        title: awaiting.title,
      });
    if (rework)
      result.returned.push({
        ...report,
        taskId: rework.taskId,
        title: rework.title,
      });
  }
  return result;
}

async function employeeReviews(
  manager: EntityManager,
  company: string,
  items: Item[],
) {
  const latest = new Map<string, Item>();
  for (const item of items) {
    if (!item.active) continue;
    const key = item.assignmentId + '/' + item.employeeUserId;
    const prior = latest.get(key);
    if (!prior || item.recordedAt > prior.recordedAt) latest.set(key, item);
  }
  const candidates = [...latest.values()].filter(
    (i) => i.stage === 'SUPERVISOR_REVIEW' || i.stage === 'EMPLOYEE_REWORK',
  );
  const reviews: {
    awaiting: ReviewLink[];
    rejected: ReviewLink[];
    resubmitted: ReviewLink[];
  } = { awaiting: [], rejected: [], resubmitted: [] };
  if (!candidates.length) return reviews;
  // Only the first published update following an actual rejection is a resubmission.
  const replacements = await manager.query<{ id: string }[]>(
    `SELECT current_item.id FROM public.task_hierarchy_items current_item
     JOIN public.task_progress_updates submitted ON submitted.company_id = current_item.company_id
       AND submitted.id = current_item.progress_update_id
     JOIN LATERAL (
       SELECT prior.id FROM public.task_hierarchy_items prior JOIN public.task_progress_updates p
         ON p.company_id = prior.company_id AND p.id = prior.progress_update_id
       WHERE prior.company_id = current_item.company_id AND prior.assignment_id = current_item.assignment_id
         AND prior.employee_user_id = current_item.employee_user_id AND p.recorded_at < submitted.recorded_at
       ORDER BY p.recorded_at DESC, prior.created_at DESC, prior.id LIMIT 1
     ) previous ON true
     WHERE current_item.company_id = $1 AND current_item.id = ANY($2::uuid[])
       AND EXISTS (SELECT 1 FROM public.task_hierarchy_events decision
         WHERE decision.company_id = current_item.company_id AND decision.item_id = previous.id
           AND decision.event_type = 'SUPERVISOR_REJECTED' AND decision.stage = 'EMPLOYEE_REWORK'
           AND decision.recipient_user_id = current_item.employee_user_id AND decision.occurred_at < submitted.recorded_at)`,
    [
      company,
      candidates
        .filter((item) => item.stage === 'SUPERVISOR_REVIEW')
        .map((item) => item.id),
    ],
  );
  const resubmitted = new Set(replacements.map((row) => row.id));
  for (const {
    id,
    taskId,
    title,
    localDate,
    employeeName,
    stage,
  } of candidates) {
    const section =
      stage === 'EMPLOYEE_REWORK'
        ? reviews.rejected
        : resubmitted.has(id)
          ? reviews.resubmitted
          : reviews.awaiting;
    section.push({ id, taskId, title, date: localDate, employeeName });
  }
  return reviews;
}

export async function readDashboardOverview(
  manager: EntityManager,
  actor: Actor,
  scope: WorkScope,
) {
  const [day] = await manager.query<{ today: string; yesterday: string }[]>(
    `SELECT to_char(local_day,'YYYY-MM-DD') AS today, to_char(local_day-1,'YYYY-MM-DD') AS yesterday
     FROM (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS local_day) day`,
  );
  const { companyId } = scope;
  const totals = await taskTotals(manager, actor, scope);
  const context = { manager, actor, scope };
  if (actor.role === 'ADMIN') {
    const reporting = await readAdminReporting(manager, scope, day.yesterday);
    const items = await readHierarchyItems(context, undefined, undefined, {
      excludeDeleted: true,
    });
    const links = await reportLinks(manager, companyId, items);
    const reschedules = await manager.query<TaskLink[]>(
      `SELECT r.id,t.id AS "taskId",t.title FROM public.task_reschedule_requests r
       JOIN public.tasks t ON t.company_id = r.company_id AND t.id = r.task_id AND t.deleted_at IS NULL
       JOIN public.task_assignments a ON a.company_id = r.company_id AND a.id = r.assignment_id AND a.task_id = t.id
       WHERE r.company_id = $1 AND r.stage = 'PENDING_ADMIN' AND a.unassigned_at IS NULL AND a.status = 'IN_PROGRESS'
       ORDER BY r.created_at,r.id`,
      [companyId],
    );
    const [repeat] = await manager.query<{ active: number; paused: number }[]>(
      `SELECT count(*) FILTER (WHERE is_active)::int AS active, count(*) FILTER (WHERE NOT is_active)::int AS paused
       FROM public.task_recurrences WHERE company_id = $1 AND next_execution_date IS NOT NULL`,
      [companyId],
    );
    return {
      role: actor.role,
      companyId,
      reporting,
      pending: { ...links, reschedules },
      repeat,
      tasks: {
        inProgress: totals.inProgress,
        completed: totals.completed,
        overdue: totals.overdue,
      },
    };
  }
  const reporting = await readSupervisorReporting(
    manager,
    scope,
    day.yesterday,
  );
  const hierarchy = await readHierarchy(context, undefined);
  const decisions = await reportLinks(
    manager,
    companyId,
    hierarchy.items.filter((i) => i.supervisorUserId === actor.id),
  );
  return {
    role: actor.role,
    companyId,
    reporting,
    tasks: totals,
    reviews: await employeeReviews(manager, companyId, hierarchy.items),
    report: {
      date: hierarchy.report?.localDate ?? day.today,
      submittedAt:
        hierarchy.report?.latestSubmittedAt ??
        hierarchy.report?.submittedAt ??
        null,
      followUpPending:
        'reportFollowUpPending' in hierarchy &&
        hierarchy.reportFollowUpPending === true,
      pendingDecisions: decisions.awaitingReview,
      returned: decisions.returned,
    },
  };
}
