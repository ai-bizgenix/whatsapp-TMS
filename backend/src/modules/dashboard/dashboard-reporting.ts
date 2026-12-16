import type { EntityManager } from 'typeorm';
import type { WorkScope } from '../core/core.service';
import { supervisedEmployee } from '../core/supervisor-scope';
import { readDailySubmissionReport } from '../task/task-daily-update';

type NamedRow = { id: string; name: string };
type SupervisorRow = NamedRow & {
  employeeId: string | null;
  submitted: boolean;
};

export async function readAdminReporting(
  manager: EntityManager,
  scope: WorkScope,
  date: string,
) {
  const daily = await readDailySubmissionReport(manager, scope.companyId, date);
  const missingIds = daily.employees
    .filter(
      (entry) =>
        entry.status === 'NOT_SUBMITTED' && entry.eligibleTaskCount > 0,
    )
    .map((entry) => entry.employeeId);
  const missingDepartments: (NamedRow & { employees: NamedRow[] })[] =
    await manager.query(
      `SELECT d.id, d.name,
       jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name) ORDER BY lower(e.name), e.id) AS employees
     FROM public.departments d JOIN public.employee_departments p
       ON p.company_id = d.company_id AND p.department_id = d.id
     JOIN public.employees e ON e.company_id = p.company_id AND e.id = p.employee_id
     WHERE d.company_id = $1 AND e.id = ANY($2::uuid[])
     GROUP BY d.id, d.name ORDER BY lower(d.name), d.id`,
      [scope.companyId, missingIds],
    );

  // A submitted report remains historical evidence even after an account is disabled.
  const supervisors: SupervisorRow[] = await manager.query(
    `SELECT m.user_id AS id, COALESCE(e.name, u.display_name) AS name,
       m.employee_id AS "employeeId", r.id IS NOT NULL AS submitted
     FROM public.company_memberships m JOIN public.users u ON u.id = m.user_id
     LEFT JOIN public.employees e ON e.company_id = m.company_id AND e.id = m.employee_id
     LEFT JOIN public.supervisor_task_reports r ON r.company_id = m.company_id
       AND r.supervisor_user_id = m.user_id AND r.local_date = $2::date
     WHERE m.company_id = $1 AND (r.id IS NOT NULL OR (
       m.role = 'SUPERVISOR' AND m.is_active AND u.is_active AND e.is_active
       AND m.created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
     ))
     ORDER BY lower(COALESCE(e.name, u.display_name)), m.user_id`,
    [scope.companyId, date],
  );
  const submittedSupervisors: Omit<SupervisorRow, 'submitted'>[] = [];
  const missingSupervisors: Omit<SupervisorRow, 'submitted'>[] = [];
  for (const { submitted, ...person } of supervisors) {
    (submitted ? submittedSupervisors : missingSupervisors).push(person);
  }
  return { date, submittedSupervisors, missingSupervisors, missingDepartments };
}

export async function readSupervisorReporting(
  manager: EntityManager,
  scope: WorkScope,
  date: string,
) {
  const submittedEmployees: NamedRow[] = [];
  const missingEmployees: NamedRow[] = [];
  const noEligibleEmployees: NamedRow[] = [];
  const reporting = {
    date,
    submittedEmployees,
    missingEmployees,
    noEligibleEmployees,
  };
  const departments = scope.supervisorDepartmentIds;
  if (!departments?.length) return reporting;

  // There is one Daily Update per employee, even for employees placed in several departments.
  const daily = await readDailySubmissionReport(manager, scope.companyId, date);
  const entries = new Map(
    daily.employees.map((entry) => [entry.employeeId, entry]),
  );
  const team: NamedRow[] = await manager.query(
    `SELECT e.id, e.name FROM public.employees e
     WHERE e.company_id = $1 AND ${supervisedEmployee('e', '$2')}
       AND (e.id = ANY($4::uuid[]) OR (e.is_active AND
         e.created_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')))
     ORDER BY lower(e.name), e.id`,
    [scope.companyId, departments, date, [...entries.keys()]],
  );
  for (const person of team) {
    const entry = entries.get(person.id);
    if (entry?.status === 'SUBMITTED') submittedEmployees.push(person);
    else if (entry && entry.eligibleTaskCount > 0)
      missingEmployees.push(person);
    else noEligibleEmployees.push(person);
  }
  return reporting;
}
