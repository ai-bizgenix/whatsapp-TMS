import type { PaginatedResponse } from '../dashboard/types';

export const freezeStages = {
  PENDING_SUPERVISOR: 'Awaiting Supervisor',
  PENDING_ADMIN: 'Awaiting Admin',
  APPROVED_FROZEN: 'Approved – Frozen',
  AWAITING_SUPERVISOR_REPLY: 'Returned to Supervisor',
  SUPERVISOR_REJECTED: 'Rejected by Supervisor',
  RETURNED_TO_EMPLOYEE: 'Returned to employee',
  REACTIVATED: 'Reactivated',
  CANCELLED: 'Cancelled',
} as const;
export type FreezeStage = keyof typeof freezeStages;
export type FreezeScope = 'open' | 'history' | 'all';
export type FreezeAction = 'APPROVE' | 'REJECT' | 'REPLY';
export type FreezeRequest = {
  id: string;
  companyId: string;
  taskId: string;
  assignmentId: string;
  departmentId: string | null;
  routingDepartmentIds: string[];
  employeeId: string | null;
  temporaryEmployeeId: string | null;
  assignmentType: 'INTERNAL' | 'TEMPORARY';
  employeeName: string;
  taskTitle: string;
  referenceId: string;
  reason: string;
  requestedDate: string;
  approvedDate: string | null;
  effectiveDueAt: string | null;
  frozenAt: string;
  stage: FreezeStage;
  adminUserId: string | null;
  adminMessage: string | null;
  supervisorUserId: string | null;
  supervisorRepliedAt: string | null;
  supervisorMessage: string | null;
  allowedActions: FreezeAction[];
  revision: number;
};
export type FreezeFilters = {
  assignee: string; temporaryEmployeeId: string; supervisor: string;
  departmentId: string; shopId: string; datePeriod: string;
};

export const openStages: readonly FreezeStage[] = [
  'PENDING_SUPERVISOR', 'PENDING_ADMIN', 'APPROVED_FROZEN', 'AWAITING_SUPERVISOR_REPLY',
];

export function matchesRequest(row: FreezeRequest, filters: FreezeFilters, search: string,
  calendarDate: (instant: number) => string) {
  const query = search.trim().toLowerCase();
  const due = row.effectiveDueAt ? calendarDate(Date.parse(row.effectiveDueAt)) : '';
  return (!filters.assignee || row.employeeId === filters.assignee)
    && (!filters.temporaryEmployeeId || row.temporaryEmployeeId === filters.temporaryEmployeeId)
    && (!filters.departmentId || row.departmentId === filters.departmentId || row.routingDepartmentIds.includes(filters.departmentId))
    && (!filters.datePeriod || due.startsWith(filters.datePeriod))
    && (!query || [row.taskTitle, row.referenceId, row.employeeName, row.reason].some((text) => text.toLowerCase().includes(query)));
}

type ReadPage = (company: string, query: URLSearchParams) => Promise<PaginatedResponse<FreezeRequest>>;

export function requestQuery(scope: FreezeScope, stage: FreezeStage | '', page: number, perPage: number) {
  const params = new URLSearchParams({ scope, page: String(page), perPage: String(perPage) });
  if (stage) params.set('stage', stage);
  return params;
}

// The list API accepts only scope, stage and pagination. Read all candidate pages before
// filtering, or stop as soon as a notification's request has been located.
export async function collectRequests(read: ReadPage, company: string, scope: FreezeScope, stage: FreezeStage | '', requestId?: string | null) {
  const rows = new Map<string, FreezeRequest>();
  for (let page = 1; ; page++) {
    const batch = await read(company, requestQuery(scope, stage, page, 100));
    for (const row of batch.items) {
      if (row.companyId !== company) continue;
      if (requestId === row.id) return [row];
      if (!requestId) rows.set(row.id, row);
    }
    if (!batch.items.length || batch.page < page || batch.page * batch.perPage >= batch.total) break;
  }
  return [...rows.values()];
}

export function orderRequests(rows: FreezeRequest[]) {
  return rows.sort((a, b) => Date.parse(b.frozenAt) - Date.parse(a.frozenAt) || a.id.localeCompare(b.id));
}

export function pageRequests(rows: FreezeRequest[], page: number, perPage: number): PaginatedResponse<FreezeRequest> {
  const selected = Math.min(page, Math.max(1, Math.ceil(rows.length / perPage)));
  return { items: rows.slice((selected - 1) * perPage, selected * perPage), total: rows.length, page: selected, perPage };
}

export function latestAssignmentReplies(requests: readonly FreezeRequest[]) {
  const latest = new Map<string, FreezeRequest>();
  for (const row of requests) {
    if (row.stage !== 'RETURNED_TO_EMPLOYEE' || !row.supervisorMessage || !row.supervisorRepliedAt) continue;
    const time = Date.parse(row.supervisorRepliedAt);
    const previous = latest.get(row.assignmentId);
    if (Number.isFinite(time) && (!previous?.supervisorRepliedAt || time > Date.parse(previous.supervisorRepliedAt))) {
      latest.set(row.assignmentId, row);
    }
  }
  return latest;
}
