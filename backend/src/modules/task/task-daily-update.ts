import { BadRequestException, ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  employeeReworkEvent,
  employeeTaskDepartmentAccess,
  forwardingHistoryFrom,
} from './task-visibility';

type DailyUpdateScope = { companyId: string; employeeId: string };
type EmployeeUpdateTarget = {
  taskId: string;
  assignmentId: string;
  actorId: string;
};

type DailyReceipt = {
  localDate: string;
  submittedAt: Date | string;
  eligibleTaskCount: number;
  updatedTaskCount: number;
  eligibleTaskIds: string[];
};

type LatestUpdate = {
  taskId: string;
  updateId: string;
  note: string | null;
  status: 'PROGRESS' | 'COMPLETED';
  recordedAt: string;
  hasPhoto: boolean;
  photoWebViewLink: string | null;
};

type DailyUpdateRow = {
  localDate: string;
  currentDate: string;
  observedAt: string;
  nextRolloverAt: Date;
  eligibleTaskIds: string[];
  updatedTaskCount: number;
  reworkTaskIds?: string[];
  lateForwardedTaskIds?: string[];
  receipt: DailyReceipt | null;
  latestUpdates: LatestUpdate[];
};

export function parseDailyUpdateDate(value: unknown): string | null {
  if (value === undefined) return null;
  if (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !value.startsWith('0000')
  ) {
    const date = new Date(`${value}T00:00:00Z`);
    if (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    )
      return value;
  }
  throw new BadRequestException('Enter a valid date in YYYY-MM-DD format.');
}

// A single statement supplies the business date, timestamp and assignment snapshot.
const dailyBounds = `observed AS (
    SELECT statement_timestamp() AS observed_at,
      (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AS kolkata_date
  ), selected_day AS (
    SELECT observed.*, COALESCE($2::date, kolkata_date) AS local_date FROM observed
  ), bounds AS (
    SELECT selected_day.*,
      local_date::timestamp AT TIME ZONE 'Asia/Kolkata' AS day_start,
      (local_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata' AS day_end,
      (kolkata_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata' AS next_rollover
    FROM selected_day
  )`;

// Today uses current assignments and department access. Past dates retain their assignment history.
const eligibleAssignment = `a.started_at < b.day_end AND a.started_at <= b.observed_at
    AND (a.completed_at IS NULL OR a.completed_at >= b.day_start)
    AND (a.unassigned_at IS NULL OR
      (b.local_date < b.kolkata_date AND a.unassigned_at >= b.day_end))
    AND (b.local_date < b.kolkata_date OR ${employeeTaskDepartmentAccess('t', 'a.employee_id')})`;

const ownedQuickUpdate = `p.source = 'WEB' AND p.recorded_by_user_id = $4
    AND p.kind IN ('PROGRESS', 'COMPLETED')`;

// Callers supply service-owned SQL expressions and the employee assignment as a.
export function hasUnresolvedSupervisorRework(
  actorId: string,
  receiptAt: string,
  observedAt: string,
) {
  return `EXISTS (
    SELECT 1 FROM public.task_hierarchy_items rejected
    JOIN public.task_hierarchy_events decision
      ON decision.company_id = rejected.company_id AND decision.item_id = rejected.id
    WHERE rejected.company_id = a.company_id AND rejected.assignment_id = a.id
      AND rejected.employee_user_id = ${actorId} AND rejected.stage = 'EMPLOYEE_REWORK'
      AND decision.event_type = 'SUPERVISOR_REJECTED' AND decision.actor_role = 'SUPERVISOR'
      AND decision.stage = 'EMPLOYEE_REWORK' AND decision.recipient_user_id = rejected.employee_user_id
      AND decision.occurred_at > ${receiptAt} AND decision.occurred_at <= ${observedAt}
      AND NOT EXISTS (
        SELECT 1 FROM public.task_hierarchy_items replacement
        JOIN public.task_progress_updates progress ON progress.company_id = replacement.company_id
          AND progress.assignment_id = replacement.assignment_id AND progress.id = replacement.progress_update_id
        WHERE replacement.company_id = rejected.company_id AND replacement.assignment_id = rejected.assignment_id
          AND replacement.employee_user_id = rejected.employee_user_id
          AND progress.recorded_at > decision.occurred_at
      )
  )`;
}

// An active recipient may publish the exact late-forwarded assignment once.
export function hasUnpublishedLateForward(
  receiptAt: string,
  observedAt: string,
) {
  return `(a.assigned_at > ${receiptAt} AND a.assigned_at <= ${observedAt}
    AND EXISTS (
      SELECT 1 ${forwardingHistoryFrom('a.company_id', 'a.task_id')}
      AND recipient.id = a.id AND supervisor.role = 'SUPERVISOR'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.task_hierarchy_items published
      WHERE published.company_id = a.company_id AND published.assignment_id = a.id
    ))`;
}

const dailyReceipt = `receipt AS (
    SELECT r.* FROM public.employee_daily_task_submissions r CROSS JOIN bounds b
    WHERE r.company_id = $1 AND r.employee_id = $3 AND r.local_date = b.local_date
  )`;

const sameDaySupplementalUpdates = `supplemental_candidates AS (
    SELECT a.id AS assignment_id, a.task_id,
      ${hasUnresolvedSupervisorRework('$4', 'r.submitted_at', 'b.observed_at')} AS needs_rework,
      ${hasUnpublishedLateForward('r.submitted_at', 'b.observed_at')} AS late_forward
    FROM public.task_assignments a
    JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
    CROSS JOIN bounds b CROSS JOIN receipt r
    WHERE a.company_id = r.company_id AND a.employee_id = r.employee_id AND b.local_date = b.kolkata_date
      AND ${eligibleAssignment}
  ), supplemental AS (
    SELECT * FROM supplemental_candidates WHERE needs_rework OR late_forward
  )`;

// A rejection of this employee's branch invalidates only earlier evidence.
function freshEmployeeProgress(before: string, assignmentOnly = 'false') {
  return `NOT EXISTS (
      SELECT 1 FROM public.task_hierarchy_items rejected
      JOIN public.task_hierarchy_events decision
        ON decision.company_id = rejected.company_id AND decision.item_id = rejected.id
      WHERE rejected.company_id = a.company_id AND rejected.task_id = a.task_id
        AND rejected.employee_user_id = p.recorded_by_user_id
        AND (NOT (${assignmentOnly}) OR rejected.assignment_id = a.id)
        AND ${employeeReworkEvent('decision')}
        AND decision.occurred_at >= p.recorded_at AND decision.occurred_at < ${before}
    )`;
}

const readDailyUpdate = (
  hierarchyAvailable: boolean,
) => `WITH ${dailyBounds}, ${dailyReceipt}, ${hierarchyAvailable ? `${sameDaySupplementalUpdates}, ` : ''}eligible AS (
    SELECT DISTINCT a.task_id FROM public.task_assignments a
    JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
    CROSS JOIN bounds b
    WHERE a.company_id = $1 AND a.employee_id = $3 AND ${eligibleAssignment}
      AND NOT EXISTS (SELECT 1 FROM receipt)
    ${hierarchyAvailable ? 'UNION SELECT task_id FROM supplemental' : ''}
  ), latest AS (
    SELECT DISTINCT ON (a.task_id) a.task_id AS "taskId", p.id AS "updateId",
      p.note, p.kind::text AS status, p.recorded_at AS "recordedAt",
      (p.photo_drive_file_id IS NOT NULL OR p.photo_bytes IS NOT NULL) AS "hasPhoto",
      p.photo_drive_web_view_link AS "photoWebViewLink"
    FROM public.task_assignments a
    JOIN public.task_progress_updates p ON p.company_id = a.company_id AND p.assignment_id = a.id
    JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
    CROSS JOIN bounds b
    WHERE a.company_id = $1 AND a.employee_id = $3 AND ${ownedQuickUpdate}
      AND (b.local_date = b.kolkata_date OR (p.recorded_at >= b.day_start AND p.recorded_at < b.day_end))
      AND EXISTS (
        SELECT 1 FROM public.task_assignments current_assignment
        WHERE current_assignment.company_id = a.company_id AND current_assignment.task_id = a.task_id
          AND current_assignment.employee_id = a.employee_id AND current_assignment.unassigned_at IS NULL
      )
      AND ${employeeTaskDepartmentAccess('t', 'a.employee_id')}
    ORDER BY a.task_id, p.recorded_at DESC, p.id DESC
  )
  SELECT to_char(b.local_date, 'YYYY-MM-DD') AS "localDate",
    to_char(b.kolkata_date, 'YYYY-MM-DD') AS "currentDate",
    b.observed_at::text AS "observedAt", b.next_rollover AS "nextRolloverAt",
    ARRAY(SELECT task_id FROM eligible ORDER BY task_id) AS "eligibleTaskIds",
    ${
      hierarchyAvailable
        ? `ARRAY(SELECT task_id FROM supplemental WHERE needs_rework ORDER BY task_id) AS "reworkTaskIds",
    ARRAY(SELECT task_id FROM supplemental WHERE late_forward ORDER BY task_id) AS "lateForwardedTaskIds",`
        : ''
    }
    (SELECT count(*)::int FROM eligible e WHERE EXISTS (
      SELECT 1 FROM public.task_assignments a
      JOIN public.task_progress_updates p ON p.company_id = a.company_id AND p.assignment_id = a.id
      WHERE a.company_id = $1 AND a.employee_id = $3 AND a.task_id = e.task_id
        AND ${ownedQuickUpdate} AND p.recorded_at >= b.day_start AND p.recorded_at < b.day_end
        ${
          hierarchyAvailable
            ? `AND (b.local_date < b.kolkata_date OR (a.unassigned_at IS NULL AND p.recorded_at <= b.observed_at))
          AND (NOT EXISTS (SELECT 1 FROM receipt) OR EXISTS (
            SELECT 1 FROM supplemental WHERE assignment_id = a.id AND p.recorded_at >= a.assigned_at
          ))
          AND ${freshEmployeeProgress('b.day_end', 'EXISTS (SELECT 1 FROM receipt)')}`
            : ''
        }
    )) AS "updatedTaskCount",
    (SELECT jsonb_build_object(
      'localDate', to_char(r.local_date, 'YYYY-MM-DD'), 'submittedAt', r.submitted_at,
      'eligibleTaskCount', r.eligible_task_count, 'updatedTaskCount', r.updated_task_count,
      'eligibleTaskIds', r.eligible_task_ids
    ) FROM receipt r) AS receipt,
    COALESCE((SELECT jsonb_agg(latest ORDER BY "taskId") FROM latest), '[]'::jsonb) AS "latestUpdates"
  FROM bounds b`;

export async function lockHierarchyCompany(
  manager: EntityManager,
  companyId: string,
) {
  await manager.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('task-hierarchy:' || $1::text, 0))`,
    [companyId],
  );
}

export async function lockEmployeeDay(
  manager: EntityManager,
  scope: DailyUpdateScope,
) {
  // Scope the lock across midnight as well. The current date is resolved after it is acquired.
  await manager.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('employee-daily-update:' || $1::text || ':' || $2::text, 0))`,
    [scope.companyId, scope.employeeId],
  );
}

export async function checkOpenEmployeeDay(
  manager: EntityManager,
  scope: DailyUpdateScope,
  completedAt?: string | null,
  target?: EmployeeUpdateTarget,
) {
  await lockEmployeeDay(manager, scope);
  const [day]: {
    recordedAt: string;
    submitted: boolean;
    outsideCompletionDay: boolean;
    supplementalAllowed?: boolean;
  }[] = await manager.query(
    `WITH work_time AS (SELECT clock_timestamp() AS recorded_at), receipt AS (
       SELECT submitted_at FROM public.employee_daily_task_submissions CROSS JOIN work_time
       WHERE company_id = $1 AND employee_id = $2
         AND local_date = (recorded_at AT TIME ZONE 'Asia/Kolkata')::date
     )
     SELECT recorded_at::text AS "recordedAt", EXISTS (SELECT 1 FROM receipt) AS submitted,
     ($3::timestamptz IS NOT NULL AND
       ($3::timestamptz AT TIME ZONE 'Asia/Kolkata')::date <> (recorded_at AT TIME ZONE 'Asia/Kolkata')::date
     ) AS "outsideCompletionDay"${
       target
         ? `, EXISTS (
       SELECT 1 FROM public.task_assignments a
       JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
       CROSS JOIN receipt r
       WHERE a.company_id = $1 AND a.employee_id = $2 AND a.task_id = $4 AND a.id = $5
         AND a.unassigned_at IS NULL AND a.started_at <= work_time.recorded_at
         AND ${employeeTaskDepartmentAccess('t', 'a.employee_id')}
         AND (${hasUnresolvedSupervisorRework('$6', 'r.submitted_at', 'work_time.recorded_at')}
           OR ${hasUnpublishedLateForward('r.submitted_at', 'work_time.recorded_at')})
     ) AS "supplementalAllowed"`
         : ''
     }
     FROM work_time`,
    [
      scope.companyId,
      scope.employeeId,
      completedAt ?? null,
      ...(target ? [target.taskId, target.assignmentId, target.actorId] : []),
    ],
  );
  if (day.submitted && !day.supplementalAllowed)
    throw new ConflictException(
      'Today’s task updates have already been submitted.',
    );
  if (day.outsideCompletionDay)
    throw new ConflictException('This assignment is already completed.');
  return day.recordedAt;
}

async function readDay(
  manager: EntityManager,
  scope: DailyUpdateScope,
  actorId: string,
  date: string | null,
  hierarchyAvailable: boolean,
) {
  const [row]: DailyUpdateRow[] = await manager.query(
    readDailyUpdate(hierarchyAvailable),
    [scope.companyId, date, scope.employeeId, actorId],
  );
  if (row.localDate > row.currentDate)
    throw new BadRequestException('Choose today or a past date.');
  return row;
}

function summaryOf(row: DailyUpdateRow) {
  const { receipt } = row;
  const hasSupplemental = Boolean(
    row.reworkTaskIds?.length || row.lateForwardedTaskIds?.length,
  );
  const eligibleTaskCount =
    receipt && !hasSupplemental
      ? receipt.eligibleTaskCount
      : row.eligibleTaskIds.length;
  const updatedTaskCount =
    receipt && !hasSupplemental
      ? receipt.updatedTaskCount
      : row.updatedTaskCount;
  const pendingTaskCount = eligibleTaskCount - updatedTaskCount;
  return {
    localDate: row.localDate,
    nextRolloverAt: row.nextRolloverAt.toISOString(),
    status: receipt ? ('SUBMITTED' as const) : ('NOT_SUBMITTED' as const),
    eligibleTaskCount,
    updatedTaskCount,
    pendingTaskCount,
    canSubmit:
      (!receipt || hasSupplemental) &&
      row.localDate === row.currentDate &&
      eligibleTaskCount > 0 &&
      pendingTaskCount === 0,
    receipt: receipt
      ? { ...receipt, submittedAt: new Date(receipt.submittedAt).toISOString() }
      : null,
    latestUpdates: row.latestUpdates,
    ...(row.reworkTaskIds?.length ? { reworkTaskIds: row.reworkTaskIds } : {}),
    ...(row.lateForwardedTaskIds?.length
      ? { lateForwardedTaskIds: row.lateForwardedTaskIds }
      : {}),
  };
}

export async function employeeDailySummary(
  manager: EntityManager,
  scope: DailyUpdateScope,
  actorId: string,
  date: string | null,
  hierarchyAvailable = false,
) {
  return summaryOf(
    await readDay(manager, scope, actorId, date, hierarchyAvailable),
  );
}

async function lockEmployeeTasks(
  manager: EntityManager,
  scope: DailyUpdateScope,
  actorId: string,
  date: string | null,
) {
  const rows: { id: string }[] = await manager.query(
    `WITH ${dailyBounds}, ${dailyReceipt}, ${sameDaySupplementalUpdates}
     SELECT t.id FROM public.tasks t CROSS JOIN bounds b
     WHERE t.company_id = $1 AND b.local_date = b.kolkata_date
       AND (NOT EXISTS (SELECT 1 FROM receipt) OR EXISTS (SELECT 1 FROM supplemental WHERE task_id = t.id))
       AND EXISTS (
         SELECT 1 FROM public.task_assignments a
         WHERE a.company_id = t.company_id AND a.task_id = t.id AND a.employee_id = $3
           AND a.unassigned_at IS NULL AND (a.completed_at IS NULL OR a.completed_at >= b.day_start)
       )
     ORDER BY t.id FOR UPDATE OF t`,
    [scope.companyId, date, scope.employeeId, actorId],
  );
  return new Set(rows.map(({ id }) => id));
}

async function publishEmployeeHierarchyUpdates(
  manager: EntityManager,
  scope: DailyUpdateScope,
  actorId: string,
  row: DailyUpdateRow,
) {
  const published: { taskId: string }[] = await manager.query(
    `WITH day AS (
       SELECT $2::date AS local_date,
         $2::date::timestamp AT TIME ZONE 'Asia/Kolkata' AS day_start,
         $4::timestamptz AS submitted_at
     ), created AS (
       INSERT INTO public.task_hierarchy_items (
         company_id, task_id, assignment_id, employee_user_id, local_date,
         progress_update_id, supervisor_user_id, admin_user_id, stage
       )
       SELECT a.company_id, a.task_id, a.id, member.user_id, b.local_date,
         evidence.id, CASE WHEN assigner.role = 'SUPERVISOR' THEN assigner.user_id END,
         CASE WHEN assigner.role = 'ADMIN' THEN assigner.user_id ELSE provenance.admin_user_id END,
         CASE WHEN assigner.role = 'ADMIN' THEN 'ADMIN_REVIEW' ELSE 'SUPERVISOR_REVIEW' END
       FROM public.task_assignments a
       JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
       JOIN public.employees e ON e.company_id = a.company_id AND e.id = a.employee_id AND e.is_active
       JOIN public.company_memberships member ON member.company_id = a.company_id AND member.employee_id = a.employee_id
         AND member.user_id = $6 AND member.role = 'EMPLOYEE' AND member.is_active
       JOIN public.users u ON u.id = member.user_id AND u.role = member.role AND u.is_active
       JOIN public.company_memberships assigner ON assigner.company_id = a.company_id
         AND assigner.user_id = a.assigned_by_user_id AND assigner.role IN ('ADMIN', 'SUPERVISOR')
       CROSS JOIN day b
       JOIN LATERAL (
         SELECT p.id FROM public.task_progress_updates p
         WHERE p.company_id = a.company_id AND p.assignment_id = a.id
           AND p.source = 'WEB' AND p.recorded_by_user_id = member.user_id
           AND p.kind IN ('PROGRESS', 'COMPLETED')
           AND p.recorded_at >= b.day_start AND p.recorded_at <= b.submitted_at
           ${row.receipt ? 'AND p.recorded_at >= a.assigned_at' : ''}
           AND ${freshEmployeeProgress('b.submitted_at', row.receipt ? 'true' : undefined)}
         ORDER BY p.recorded_at DESC, p.id DESC LIMIT 1
       ) evidence ON true
       LEFT JOIN LATERAL (
         SELECT source.assigned_by_user_id AS admin_user_id
         ${forwardingHistoryFrom('a.company_id', 'a.task_id')}
           AND recipient.id = a.id
         ORDER BY h.occurred_at DESC, h.id DESC LIMIT 1
       ) provenance ON assigner.role = 'SUPERVISOR'
       WHERE a.company_id = $1 AND a.task_id = ANY($3::uuid[]) AND a.employee_id = $5
         AND a.started_at <= b.submitted_at AND a.unassigned_at IS NULL
         AND (a.completed_at IS NULL OR a.completed_at >= b.day_start)
         AND ${employeeTaskDepartmentAccess('t', 'a.employee_id')}
       ON CONFLICT (company_id, progress_update_id) DO NOTHING
       RETURNING *
     ), superseded AS (
       UPDATE public.task_hierarchy_items previous
       SET stage = 'SUPERSEDED', revision = previous.revision + 1, updated_at = clock_timestamp()
       FROM created
       WHERE previous.company_id = created.company_id AND previous.assignment_id = created.assignment_id
         AND previous.employee_user_id = created.employee_user_id AND previous.local_date < created.local_date
         AND (previous.stage IN ('WAITING', 'SUPERVISOR_REVIEW') OR (
           previous.stage = 'ADMIN_REVIEW' AND previous.supervisor_user_id IS NULL
           AND previous.supervisor_report_id IS NULL
         ))
       RETURNING previous.*
     ), review_events AS (
       SELECT company_id, task_id, assignment_id, id, employee_user_id, stage, revision, local_date,
         'EMPLOYEE_UPDATE_RECEIVED' AS event_type,
         COALESCE(supervisor_user_id, admin_user_id) AS recipient_user_id FROM created
       UNION ALL
       SELECT company_id, task_id, assignment_id, id, employee_user_id, stage, revision, local_date,
         'REVIEW_SUPERSEDED', COALESCE(supervisor_user_id, admin_user_id) FROM superseded
     ), inserted_events AS (
       INSERT INTO public.task_hierarchy_events (
         company_id, task_id, assignment_id, item_id, actor_user_id, actor_role, event_type,
         stage, recipient_user_id, item_revision, local_date
       )
       SELECT company_id, task_id, assignment_id, id, employee_user_id, 'EMPLOYEE',
         event_type, stage, recipient_user_id, revision, local_date FROM review_events
       RETURNING task_id, event_type
     )
     SELECT task_id AS "taskId" FROM inserted_events WHERE event_type = 'EMPLOYEE_UPDATE_RECEIVED'`,
    [
      scope.companyId,
      row.localDate,
      row.eligibleTaskIds,
      row.observedAt,
      scope.employeeId,
      actorId,
    ],
  );
  return published;
}

export async function submitEmployeeDay(
  manager: EntityManager,
  scope: DailyUpdateScope,
  actorId: string,
  date: string | null,
  hierarchyAvailable = false,
) {
  let lockedTasks: Set<string> | undefined;
  if (hierarchyAvailable) {
    await lockHierarchyCompany(manager, scope.companyId);
    lockedTasks = await lockEmployeeTasks(manager, scope, actorId, date);
  }
  await lockEmployeeDay(manager, scope);
  const row = await readDay(manager, scope, actorId, date, hierarchyAvailable);
  const summary = summaryOf(row);
  if (
    summary.receipt &&
    !row.reworkTaskIds?.length &&
    !row.lateForwardedTaskIds?.length
  )
    return summary;
  if (row.localDate !== row.currentDate)
    throw new ConflictException({
      message: 'The daily cycle has changed. Review today’s task updates.',
      ...(await employeeDailySummary(
        manager,
        scope,
        actorId,
        null,
        hierarchyAvailable,
      )),
    });
  if (!summary.canSubmit)
    throw new ConflictException({
      message: summary.eligibleTaskCount
        ? 'Update every eligible task before submitting.'
        : 'You have no eligible tasks to submit today.',
      ...summary,
    });
  if (
    lockedTasks &&
    row.eligibleTaskIds.some((taskId) => !lockedTasks.has(taskId))
  )
    throw new ConflictException({
      message:
        'Your eligible tasks changed. Review today’s updates and submit again.',
      ...summary,
    });

  if (summary.receipt) {
    const published = await publishEmployeeHierarchyUpdates(
      manager,
      scope,
      actorId,
      row,
    );
    const publishedTaskIds = new Set(published.map(({ taskId }) => taskId));
    if (row.eligibleTaskIds.some((taskId) => !publishedTaskIds.has(taskId)))
      throw new ConflictException({
        message:
          'Your eligible tasks changed. Review today’s updates and submit again.',
        ...summary,
      });
    return summaryOf({ ...row, reworkTaskIds: [], lateForwardedTaskIds: [] });
  }

  const [receipt]: DailyReceipt[] = await manager.query(
    `INSERT INTO public.employee_daily_task_submissions (
       company_id, employee_id, local_date, submitted_at, eligible_task_count, updated_task_count, eligible_task_ids
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING to_char(local_date, 'YYYY-MM-DD') AS "localDate", submitted_at AS "submittedAt",
       eligible_task_count AS "eligibleTaskCount", updated_task_count AS "updatedTaskCount", eligible_task_ids AS "eligibleTaskIds"`,
    [
      scope.companyId,
      scope.employeeId,
      row.localDate,
      row.observedAt,
      summary.eligibleTaskCount,
      summary.updatedTaskCount,
      row.eligibleTaskIds,
    ],
  );
  if (hierarchyAvailable)
    await publishEmployeeHierarchyUpdates(manager, scope, actorId, row);
  return summaryOf({ ...row, receipt });
}

type DailySubmissionReportRow = {
  localDate: string;
  currentDate: string;
  employees: {
    employeeId: string;
    employeeName: string;
    status: 'SUBMITTED' | 'NOT_SUBMITTED';
    eligibleTaskCount: number;
    submittedAt: string | null;
  }[];
};

export async function readDailySubmissionReport(
  manager: EntityManager,
  companyId: string,
  date: string,
) {
  const [report]: DailySubmissionReportRow[] = await manager.query(
    `WITH ${dailyBounds}, required AS (
       SELECT a.employee_id, count(DISTINCT a.task_id)::int AS eligible_task_count
       FROM public.task_assignments a
       JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
       CROSS JOIN bounds b
       WHERE a.company_id = $1 AND ${eligibleAssignment} AND EXISTS (
         SELECT 1 FROM public.company_memberships m
         WHERE m.company_id = a.company_id AND m.employee_id = a.employee_id AND m.role = 'EMPLOYEE'
       )
       GROUP BY a.employee_id
     ), submission_status AS (
       SELECT e.id AS "employeeId", e.name AS "employeeName",
         CASE WHEN r.submitted_at IS NULL THEN 'NOT_SUBMITTED' ELSE 'SUBMITTED' END AS status,
         COALESCE(r.eligible_task_count, required.eligible_task_count) AS "eligibleTaskCount",
         r.submitted_at AS "submittedAt"
       FROM public.employees e CROSS JOIN bounds b
       LEFT JOIN required ON required.employee_id = e.id
       LEFT JOIN public.employee_daily_task_submissions r
         ON r.company_id = e.company_id AND r.employee_id = e.id AND r.local_date = b.local_date
       WHERE e.company_id = $1 AND (required.employee_id IS NOT NULL OR r.employee_id IS NOT NULL)
     )
     SELECT to_char(b.local_date, 'YYYY-MM-DD') AS "localDate",
       to_char(b.kolkata_date, 'YYYY-MM-DD') AS "currentDate",
       COALESCE((SELECT jsonb_agg(s ORDER BY lower(s."employeeName"), s."employeeId") FROM submission_status s), '[]'::jsonb) AS employees
     FROM bounds b`,
    [companyId, date],
  );
  if (report.localDate > report.currentDate)
    throw new BadRequestException('Choose today or a past date.');
  return { localDate: report.localDate, employees: report.employees };
}
