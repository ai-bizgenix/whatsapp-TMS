import { supervisedEmployee } from '../core/supervisor-scope';

// All aliases and expressions here are supplied by server-owned task queries.
export function currentDepartments(membership: string) {
  return `ARRAY(SELECT sd.department_id FROM public.supervisor_departments sd
    JOIN public.departments d ON d.company_id = sd.company_id AND d.id = sd.department_id AND d.is_active
    WHERE sd.company_id = ${membership}.company_id AND sd.supervisor_user_id = ${membership}.user_id)`;
}

export function supervisorAccess(
  employee: string,
  departments: string,
  assignment = 'a',
  task = 't',
  routing: string | null = 'r.routing_department_ids',
) {
  const routed = (department: string) =>
    routing ? `AND ${department} = ANY(${routing})` : '';
  return `((${task}.department_id IS NOT NULL AND ${task}.department_id = ANY(${departments}::uuid[]) ${routed(task + '.department_id')})
    OR (${task}.department_id IS NULL AND EXISTS (
      SELECT 1 FROM public.employee_departments p WHERE p.company_id = ${assignment}.company_id AND p.employee_id = ${assignment}.employee_id
        AND p.department_id = ANY(${departments}::uuid[]) ${routed('p.department_id')}
    ) AND NOT EXISTS (
      SELECT 1 FROM public.task_assignments other JOIN public.employees person
        ON person.company_id = other.company_id AND person.id = other.employee_id
      WHERE other.company_id = ${task}.company_id AND other.task_id = ${task}.id AND other.unassigned_at IS NULL
        AND other.employee_id <> ${employee}::uuid AND NOT (${supervisedEmployee('person', departments)})
    )))`;
}

export function availableRescheduleReviewer(
  assignment: string,
  task: string,
  existingRequest?: string,
) {
  return `EXISTS (SELECT 1 FROM public.company_memberships reviewer
    JOIN public.users reviewer_user ON reviewer_user.id = reviewer.user_id AND reviewer_user.role = reviewer.role AND reviewer_user.is_active
    JOIN public.employees reviewer_employee ON reviewer_employee.company_id = reviewer.company_id
      AND reviewer_employee.id = reviewer.employee_id AND reviewer_employee.is_active
    CROSS JOIN LATERAL (SELECT ${currentDepartments('reviewer')} AS ids) placements
    WHERE reviewer.company_id = ${task}.company_id AND reviewer.is_active AND reviewer.role = 'SUPERVISOR'
      ${existingRequest ? `AND (${existingRequest}.supervisor_user_id IS NULL OR reviewer.user_id = ${existingRequest}.supervisor_user_id)` : ''}
      AND ${supervisorAccess('reviewer.employee_id', 'placements.ids', assignment, task, existingRequest ? existingRequest + '.routing_department_ids' : null)})`;
}
