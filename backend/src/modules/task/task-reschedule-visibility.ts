import type { EntityManager } from 'typeorm';

export async function reschedulesAvailable(manager: EntityManager) {
  const [schema] = await manager.query(
    "SELECT to_regclass('public.task_reschedule_requests') IS NOT NULL AS reschedules",
  );
  return schema?.reschedules === true;
}

// Aliases and time expressions are supplied by server-owned queries only.
// Approval has its calendar effect even if the cleanup worker is offline.
export function unfrozenAssignment(
  assignment: string,
  at = 'statement_timestamp()',
) {
  return `NOT EXISTS (
    SELECT 1 FROM public.task_reschedule_requests hold_request
    WHERE hold_request.company_id = ${assignment}.company_id AND hold_request.assignment_id = ${assignment}.id
      AND hold_request.frozen_at <= (${at})
      AND (hold_request.released_at IS NULL OR hold_request.released_at > (${at}))
      AND (hold_request.approved_date IS NULL OR
        GREATEST(hold_request.admin_decided_at, hold_request.approved_date::timestamp AT TIME ZONE 'Asia/Kolkata') > (${at}))
  )`;
}

export function effectiveAssignmentDue(assignment: string, task: string) {
  return `COALESCE(${assignment}.rescheduled_due_at, ${task}.due_at)`;
}

// Preserve genuinely unassigned tasks. A completed sibling cannot make
// the only in-progress, frozen assignment count as actionable.
export function actionableTask(task: string, at = 'statement_timestamp()') {
  return `(NOT EXISTS (
    SELECT 1 FROM public.task_assignments open_work
    WHERE open_work.company_id = ${task}.company_id AND open_work.task_id = ${task}.id
      AND open_work.unassigned_at IS NULL AND open_work.status = 'IN_PROGRESS'
  ) OR EXISTS (
    SELECT 1 FROM public.task_assignments open_work
    WHERE open_work.company_id = ${task}.company_id AND open_work.task_id = ${task}.id
      AND open_work.unassigned_at IS NULL AND open_work.status = 'IN_PROGRESS'
      AND ${unfrozenAssignment('open_work', at)}
  ))`;
}
