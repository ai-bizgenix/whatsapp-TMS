// Callers supply fixed SQL aliases and parameter placeholders.
export function supervisedEmployee(employee: string, departments: string) {
  return `EXISTS (
      SELECT 1 FROM public.employee_departments placement
      WHERE placement.company_id = ${employee}.company_id AND placement.employee_id = ${employee}.id
        AND placement.department_id = ANY(${departments}::uuid[])
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.company_memberships supervisor
      WHERE supervisor.company_id = ${employee}.company_id
        AND supervisor.employee_id = ${employee}.id AND supervisor.role = 'SUPERVISOR'
    )`;
}

export function employeeInCompanyDepartment(
  employee: string,
  department: string,
) {
  return `EXISTS (
    SELECT 1 FROM public.employee_departments company_roster
    WHERE company_roster.company_id = ${employee}.company_id AND company_roster.employee_id = ${employee}.id
      AND company_roster.department_id = ${department}
  )`;
}
