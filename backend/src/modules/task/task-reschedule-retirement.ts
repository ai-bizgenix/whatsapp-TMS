import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { unfrozenAssignment } from './task-reschedule-visibility';
import { availableRescheduleReviewer } from './task-reschedule-routing';
import { temporaryAssignmentSupervisor } from './task-visibility';

export async function routedRequests(
  manager: EntityManager,
  companyId: string,
  taskId: string,
  retiring: readonly string[],
) {
  const rows: { id: string }[] = await manager.query(
    `SELECT r.id FROM public.task_reschedule_requests r
     JOIN public.task_assignments a ON a.company_id = r.company_id AND a.id = r.assignment_id AND a.task_id = r.task_id
     JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
     WHERE r.company_id = $1 AND r.task_id = $2 AND a.unassigned_at IS NULL AND NOT (a.id = ANY($3::uuid[]))
       AND r.stage IN ('PENDING_SUPERVISOR','PENDING_ADMIN','AWAITING_SUPERVISOR_REPLY')
       AND ${availableRescheduleReviewer('a', 't', 'r')}`,
    [companyId, taskId, retiring],
  );
  return rows.map(({ id }) => id);
}

// A directly assigned temporary worker may derive its reporter from a regular
// supervisor on the same task. Keep that dependency stable across roster edits.
export async function frozenTemporaryReporters(
  manager: EntityManager,
  companyId: string,
  taskId: string,
) {
  const rows: { id: string; reporter: string | null }[] = await manager.query(
    `SELECT a.id, ${temporaryAssignmentSupervisor('a', 't', { includeTemporaryHandoff: true })} AS reporter
     FROM public.task_assignments a JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id
     JOIN public.company_memberships issuer ON issuer.company_id = a.company_id AND issuer.user_id = a.assigned_by_user_id AND issuer.role = 'ADMIN'
     WHERE a.company_id = $1 AND a.task_id = $2 AND a.temporary_employee_id IS NOT NULL AND a.unassigned_at IS NULL
       AND NOT (${unfrozenAssignment('a')}) AND NOT EXISTS (
         SELECT 1 FROM public.temporary_reporting_responsibilities r WHERE r.company_id = a.company_id
           AND r.assignment_id = a.id AND r.collector_employee_id IS NOT NULL)`,
    [companyId, taskId],
  );
  return new Map(rows.map(({ id, reporter }) => [id, reporter]));
}

export async function verifyFrozenTemporaryReporters(
  manager: EntityManager,
  companyId: string,
  taskId: string,
  before?: Map<string, string | null>,
) {
  if (!before?.size) return;
  const after = await frozenTemporaryReporters(manager, companyId, taskId);
  for (const [assignment, reporter] of after) {
    if (before.has(assignment) && before.get(assignment) !== reporter)
      throw new ConflictException(
        'The roster change would change the responsible supervisor of a frozen assignment.',
      );
  }
}

export async function ensureRescheduleRoutingCanChange(
  manager: EntityManager,
  companyId: string,
  taskId: string,
  assignmentIds: readonly string[],
) {
  if (!assignmentIds.length) return;
  const [frozen] = await manager.query(
    `SELECT a.id FROM public.task_assignments a
     WHERE a.company_id = $1 AND a.task_id = $2 AND a.id = ANY($3::uuid[])
       AND NOT (${unfrozenAssignment('a')}) LIMIT 1`,
    [companyId, taskId, assignmentIds],
  );
  if (frozen)
    throw new ConflictException(
      'The assignment has an open reschedule request. Its routing cannot change while frozen.',
    );
}

// Callers serialize changes to the roster, routing and reschedule with the task lock.
export async function cancelAssignmentReschedules(
  manager: EntityManager,
  companyId: string,
  taskId: string,
  assignmentIds: readonly string[] | null,
) {
  if (assignmentIds?.length === 0) return;
  await manager.query(
    `UPDATE public.task_reschedule_requests
     SET stage = CASE WHEN approved_date <= (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
           THEN 'REACTIVATED' ELSE 'CANCELLED' END,
         released_at = CASE WHEN approved_date <= (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
           THEN GREATEST(admin_decided_at, approved_date::timestamp AT TIME ZONE 'Asia/Kolkata')
           ELSE clock_timestamp() END, revision = revision + 1
     WHERE company_id = $1 AND task_id = $2 AND released_at IS NULL
       AND ($3::uuid[] IS NULL OR assignment_id = ANY($3::uuid[]))`,
    [companyId, taskId, assignmentIds],
  );
}
