import { BadRequestException } from '@nestjs/common';
import { id, text } from '../core/core.service';
import type { PageQuery } from '../core/database-page';

export type TemporaryEmployeeListQuery = PageQuery & {
  departmentId?: string;
  status?: string;
};

function fields(body: unknown, allowed: string[]) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !allowed.includes(key))
  ) {
    throw new BadRequestException('Check the temporary employee details.');
  }
  return body as Record<string, unknown>;
}

function employeeName(value: unknown) {
  const name = text(value, 120);
  if (name.includes('\u0000')) {
    throw new BadRequestException('Enter a valid temporary employee name.');
  }
  return name;
}

export function temporaryEmployeeDraft(body: unknown) {
  const draft = fields(body, ['name', 'companyId', 'departmentId']);
  return {
    name: employeeName(draft.name),
    companyId: draft.companyId === undefined ? undefined : id(draft.companyId),
    departmentId:
      draft.departmentId === undefined ? undefined : id(draft.departmentId),
  };
}

export function temporaryEmployeeNameUpdate(body: unknown) {
  return employeeName(fields(body, ['name']).name);
}

export function temporaryEmployeeListStatus(status: unknown) {
  switch (status) {
    case undefined:
    case 'active':
      return true;
    case 'archived':
      return false;
    case 'all':
      return null;
    default:
      throw new BadRequestException('Choose active, archived, or all.');
  }
}
