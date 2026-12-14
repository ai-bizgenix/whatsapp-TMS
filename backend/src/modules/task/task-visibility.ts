import type { EntityManager } from 'typeorm';

export async function taskDeletionAvailable(manager: EntityManager) {
  const [schema]: { available: boolean }[] = await manager.query(
    `SELECT to_regclass('public.task_deletion_notifications') IS NOT NULL AS available`,
  );
  return schema?.available === true;
}

// Callers supply a fixed task alias and an employee column or parameter.
export function employeeTaskDepartmentAccess(task: string, employeeId: string) {
  return `(${task}.department_id IS NULL OR EXISTS (
        SELECT 1 FROM public.employee_departments placement
        WHERE placement.company_id = ${task}.company_id
          AND placement.department_id = ${task}.department_id
          AND placement.employee_id = ${employeeId}
      ))`;
}

// Callers supply a service-owned event alias.
export function employeeReworkEvent(event: string) {
  return `(${event}.event_type = 'SUPERVISOR_REJECTED' OR
    (${event}.event_type = 'ADMIN_REJECTED' AND ${event}.stage = 'EMPLOYEE_REWORK'))`;
}

// Callers supply fixed SQL aliases and, for historical reads, timestamp/department expressions.
export function temporaryAssignmentSupervisor(
  assignment: string,
  task: string,
  {
    at,
    department = `${task}.department_id`,
    includeTemporaryHandoff = false,
  }: {
    at?: string;
    department?: string;
    includeTemporaryHandoff?: boolean;
  } = {},
) {
  const current = `owner.unassigned_at IS NULL${
    includeTemporaryHandoff
      ? ` OR EXISTS (
    SELECT 1 ${temporaryForwardingHistoryFrom('owner.company_id', 'owner.task_id')}
    AND source.id = owner.id AND recipient.unassigned_at IS NULL
  )`
      : ''
  }`;
  const tenure = at
    ? `((${at} IS NULL AND (${current})) OR
         (owner.assigned_at <= ${at} AND (owner.unassigned_at IS NULL OR owner.unassigned_at > ${at})))`
    : `(${current})`;
  return `(SELECT CASE issuer.role WHEN 'SUPERVISOR' THEN issuer.user_id WHEN 'ADMIN' THEN (
      SELECT (array_agg(DISTINCT candidate.user_id))[1]
      FROM public.task_assignments owner
      JOIN public.company_memberships candidate ON candidate.company_id = owner.company_id
        AND candidate.employee_id = owner.employee_id AND candidate.role = 'SUPERVISOR' AND candidate.is_active
      JOIN public.users candidate_user ON candidate_user.id = candidate.user_id
        AND candidate_user.role = candidate.role AND candidate_user.is_active
      JOIN public.employees candidate_employee ON candidate_employee.company_id = owner.company_id
        AND candidate_employee.id = owner.employee_id AND candidate_employee.is_active
      JOIN public.supervisor_departments placement ON placement.company_id = candidate.company_id
        AND placement.supervisor_user_id = candidate.user_id AND placement.department_id = ${department}
      WHERE owner.company_id = ${assignment}.company_id AND owner.task_id = ${task}.id AND ${tenure}
      HAVING count(DISTINCT candidate.user_id) = 1
    ) END FROM public.company_memberships issuer
    WHERE issuer.company_id = ${assignment}.company_id AND issuer.user_id = ${assignment}.assigned_by_user_id)`;
}

// Callers supply service-owned column expressions or bind placeholders.
export function forwardingHistoryFrom(company: string, task: string) {
  // A forward records the exact recipient and source rows on the added
  // person's history entry. Deactivating the source does not remove protection.
  return `FROM public.task_assignment_history h
     CROSS JOIN LATERAL jsonb_array_elements(h.new_assignees) AS person(entry)
     JOIN public.task_assignments recipient ON recipient.company_id = h.company_id
       AND recipient.task_id = h.task_id AND recipient.assigned_by_user_id = h.actor_user_id
       AND recipient.id::text = person.entry #>> '{forwarding,assignmentId}'
       AND recipient.employee_id::text = person.entry ->> 'id'
     JOIN public.task_assignments source ON source.company_id = h.company_id
       AND source.task_id = h.task_id AND source.id <> recipient.id
       AND source.id::text = person.entry #>> '{forwarding,sourceAssignmentId}'
     JOIN public.company_memberships supervisor ON supervisor.company_id = h.company_id
       AND supervisor.user_id = h.actor_user_id AND supervisor.employee_id = source.employee_id
     JOIN public.company_memberships source_assigner ON source_assigner.company_id = h.company_id
       AND source_assigner.user_id = source.assigned_by_user_id AND source_assigner.role = 'ADMIN'
     JOIN public.employees employee ON employee.company_id = h.company_id AND employee.id = recipient.employee_id
     WHERE h.company_id = ${company} AND h.task_id = ${task} AND h.action = 'CHANGED'
       AND NOT (h.previous_assignees @> jsonb_build_array(jsonb_build_object('id', recipient.employee_id)))
       AND h.previous_assignees @> jsonb_build_array(jsonb_build_object('id', source.employee_id))`;
}

export function temporaryForwardingHistoryFrom(company: string, task: string) {
  return `FROM public.task_assignment_history h
     CROSS JOIN LATERAL jsonb_array_elements(h.new_assignees) AS person(entry)
     JOIN public.task_assignments recipient ON recipient.company_id = h.company_id
       AND recipient.task_id = h.task_id AND recipient.assigned_by_user_id = h.actor_user_id
       AND recipient.id::text = person.entry #>> '{forwarding,assignmentId}'
       AND recipient.temporary_employee_id::text = person.entry ->> 'temporaryEmployeeId'
     JOIN public.task_assignments source ON source.company_id = h.company_id
       AND source.task_id = h.task_id AND source.id <> recipient.id
       AND source.id::text = person.entry #>> '{forwarding,sourceAssignmentId}'
     JOIN public.company_memberships supervisor ON supervisor.company_id = h.company_id
       AND supervisor.user_id = h.actor_user_id AND supervisor.employee_id = source.employee_id
     JOIN public.company_memberships source_assigner ON source_assigner.company_id = h.company_id
       AND source_assigner.user_id = source.assigned_by_user_id AND source_assigner.role = 'ADMIN'
     JOIN public.temporary_employees temporary ON temporary.company_id = h.company_id
       AND temporary.id = recipient.temporary_employee_id
     WHERE h.company_id = ${company} AND h.task_id = ${task} AND h.action = 'CHANGED'
       AND NOT (h.previous_assignees @> jsonb_build_array(jsonb_build_object('temporaryEmployeeId', temporary.id)))
       AND h.previous_assignees @> jsonb_build_array(jsonb_build_object('id', source.employee_id))`;
}
