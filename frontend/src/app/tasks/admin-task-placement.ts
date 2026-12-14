import type { OrganizationDepartment } from '../companies/organization-api';
import type { Employee } from '../dashboard/types';

type AssigneePlacement = Pick<Employee, 'roles' | 'organizationAssignments' | 'supervisedDepartmentIds'>;
type TaskDepartment = OrganizationDepartment & { shopId: string | null };

export function adminAssigneeDepartmentIds(person: AssigneePlacement) {
  if (person.roles.includes('SUPERVISOR')) return person.supervisedDepartmentIds ?? [];
  return (person.organizationAssignments ?? []).filter(({ active }) => active).map(({ departmentId }) => departmentId);
}

export function departmentMatchesShop(department: Pick<TaskDepartment, 'shopId'>, shopId?: string | null) {
  return !shopId || department.shopId === null || department.shopId === shopId;
}

export function inferAdminTaskDepartment<T extends TaskDepartment>(
  departments: readonly T[],
  people: readonly AssigneePlacement[],
  temporaryDepartmentIds: readonly string[],
  shopId?: string | null,
) {
  if (!people.length && !temporaryDepartmentIds.length) return undefined;

  const placements = people.map(adminAssigneeDepartmentIds);
  const matches = departments.filter((department) =>
    department.active && departmentMatchesShop(department, shopId) && (shopId !== null || department.shopId === null) &&
    placements.every((ids) => ids.includes(department.id)) && temporaryDepartmentIds.every((id) => id === department.id),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
