import type { EntityManager } from 'typeorm';
import { id } from '../core/core.service';
import { employeeInCompanyDepartment } from '../core/supervisor-scope';
import { forwardingHistoryFrom } from './task-visibility';

export const forwardRecipients = `FROM public.employees e
  JOIN public.company_memberships m ON m.company_id = e.company_id
    AND m.employee_id = e.id AND m.role = 'EMPLOYEE' AND m.is_active
  JOIN public.users u ON u.id = m.user_id AND u.role = m.role AND u.is_active
  WHERE e.company_id = $1 AND e.is_active AND ${employeeInCompanyDepartment('e', '$2')}`;

export async function readForwardCandidates(
  manager: EntityManager,
  companyId: string,
  taskId: string,
  departmentId: string,
  {
    limit,
    offset,
    search = '',
    employeeId,
  }: {
    limit: number;
    offset: number;
    search?: string;
    employeeId?: string;
  },
) {
  const candidates: { employeeId: string; name: string }[] =
    await manager.query(
      `SELECT e.id AS "employeeId", e.name ${forwardRecipients}
     AND ($3 = '' OR strpos(lower(e.name), lower($3)) > 0)
     AND NOT EXISTS (
       SELECT 1 FROM public.task_assignments a
       WHERE a.company_id = e.company_id AND a.task_id = $4 AND a.employee_id = e.id AND a.unassigned_at IS NULL
      ) ${employeeId === undefined ? '' : 'AND e.id = $7'}
      ORDER BY lower(e.name), e.id LIMIT $5 OFFSET $6`,
      [
        companyId,
        departmentId,
        search,
        taskId,
        limit + 1,
        offset,
        ...(employeeId === undefined ? [] : [id(employeeId)]),
      ],
    );
  return {
    items: candidates.slice(0, limit),
    hasMore: candidates.length > limit,
  };
}

// Callers supply a fixed SQL alias for an assignment row.
export function adminTaskAssignment(assignment: string) {
  return `EXISTS (
    SELECT 1 FROM public.company_memberships assignment_admin
    WHERE assignment_admin.company_id = ${assignment}.company_id
      AND assignment_admin.user_id = ${assignment}.assigned_by_user_id
      AND assignment_admin.role = 'ADMIN'
  )`;
}

export function supervisorForwardingFields() {
  // The Web query supplies managed department IDs at $10 and the viewer's
  // scoped employee ID at $11, even for its own-assignment-only projection.
  const activeSource = `FROM public.task_assignments forwarding_source
    WHERE forwarding_source.company_id = t.company_id
      AND forwarding_source.task_id = t.id
      AND forwarding_source.employee_id = $11::uuid
      AND forwarding_source.unassigned_at IS NULL`;

  return `,
    CASE WHEN t.status <> 'COMPLETED' AND t.department_id = ANY($10::uuid[])
      THEN EXISTS (SELECT 1 ${activeSource} AND ${adminTaskAssignment('forwarding_source')})
      ELSE false
    END AS "canForward", visibility.forwarded_by_me AS "forwardedByMe",
    COALESCE(CASE WHEN visibility.forwarded_by_me THEN (
      SELECT jsonb_agg(to_jsonb(active_recipient) ORDER BY active_recipient.name, active_recipient."assignmentId")
      FROM (
        SELECT DISTINCT recipient.id AS "assignmentId", recipient.employee_id AS "employeeId", employee.name
        ${forwardingHistoryFrom('t.company_id', 't.id')}
          AND source.employee_id = $11::uuid AND recipient.unassigned_at IS NULL
      ) active_recipient
    ) END, '[]'::jsonb) AS "forwardedAssignments"`;
}
