import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { id } from '../core/core.service';

export async function organizationDepartments(
  manager: EntityManager,
  companyId: string,
  input: unknown,
) {
  if (!Array.isArray(input) || input.length > 100)
    throw new BadRequestException('Choose valid departments.');
  const ids = [...new Set(input.map(id))];
  if (ids.length !== input.length)
    throw new BadRequestException('Choose each department only once.');
  if (!ids.length) return [];
  const rows: { id: string }[] = await manager.query(
    `SELECT d.id FROM public.departments d
     WHERE d.company_id = $1 AND d.id = ANY($2::uuid[]) AND d.is_active
     ORDER BY d.id FOR SHARE OF d`,
    [companyId, ids],
  );
  if (rows.length !== ids.length)
    throw new BadRequestException('Choose active departments in this company.');
  return rows;
}

export async function replaceEmployeePlacements(
  manager: EntityManager,
  companyId: string,
  employeeId: string,
  placements: { id: string }[],
) {
  await manager.query(
    `DELETE FROM public.employee_departments WHERE company_id = $1 AND employee_id = $2`,
    [companyId, employeeId],
  );
  if (placements.length) {
    await manager.query(
      `INSERT INTO public.employee_departments (company_id, employee_id, department_id)
      SELECT $1, $2, department_id FROM unnest($3::uuid[]) AS placement(department_id)`,
      [companyId, employeeId, placements.map(({ id }) => id)],
    );
  }
}
