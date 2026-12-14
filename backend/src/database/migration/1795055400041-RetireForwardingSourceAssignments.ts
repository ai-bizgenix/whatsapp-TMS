import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RetireForwardingSourceAssignments1795055400041 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) {
      throw new Error('Retire legacy forwarding sources in a transaction.');
    }

    // Interpret the roster snapshots written by the original additive forward.
    await runner.query(`
      LOCK TABLE public.tasks, public.task_assignments IN ACCESS EXCLUSIVE MODE;

      WITH forwarding_sources AS (
        SELECT DISTINCT source.id, source.company_id, source.task_id
        FROM public.task_assignment_history h
        CROSS JOIN LATERAL jsonb_array_elements(h.new_assignees) AS person(entry)
        JOIN public.task_assignments recipient
          ON recipient.company_id = h.company_id AND recipient.task_id = h.task_id
          AND recipient.assigned_by_user_id = h.actor_user_id
          AND recipient.id::text = person.entry #>> '{forwarding,assignmentId}'
          AND recipient.employee_id::text = person.entry ->> 'id'
          AND recipient.unassigned_at IS NULL
        JOIN public.task_assignments source
          ON source.company_id = h.company_id AND source.task_id = h.task_id
          AND source.id <> recipient.id
          AND source.id::text = person.entry #>> '{forwarding,sourceAssignmentId}'
          AND source.unassigned_at IS NULL
        JOIN public.company_memberships supervisor
          ON supervisor.company_id = h.company_id AND supervisor.user_id = h.actor_user_id
          AND supervisor.employee_id = source.employee_id
        JOIN public.company_memberships source_assigner
          ON source_assigner.company_id = h.company_id
          AND source_assigner.user_id = source.assigned_by_user_id AND source_assigner.role = 'ADMIN'
        WHERE h.action = 'CHANGED'
          AND NOT (h.previous_assignees @> jsonb_build_array(jsonb_build_object('id', recipient.employee_id)))
          AND h.previous_assignees @> jsonb_build_array(jsonb_build_object('id', source.employee_id))
          AND h.new_assignees @> jsonb_build_array(jsonb_build_object('id', source.employee_id))
      ), retired AS (
        UPDATE public.task_assignments a
        SET unassigned_at = GREATEST(
          statement_timestamp(), a.assigned_at, a.started_at, a.completed_at
        )
        FROM forwarding_sources f
        WHERE a.company_id = f.company_id AND a.task_id = f.task_id AND a.id = f.id
        RETURNING a.company_id, a.task_id, a.id
      ), affected AS (
        SELECT DISTINCT company_id, task_id FROM retired
      ), remaining AS (
        SELECT f.company_id, f.task_id, bool_and(a.status = 'COMPLETED') AS done,
          max(a.completed_at) AS completed_at
        FROM affected f
        LEFT JOIN public.task_assignments a
          ON a.company_id = f.company_id AND a.task_id = f.task_id AND a.unassigned_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM retired r
            WHERE r.company_id = a.company_id AND r.task_id = a.task_id AND r.id = a.id
          )
        GROUP BY f.company_id, f.task_id
      )
      UPDATE public.tasks t
      SET status = CASE WHEN r.done THEN 'COMPLETED'::public.work_status
                        ELSE 'IN_PROGRESS'::public.work_status END,
          completed_at = CASE WHEN r.done THEN COALESCE(t.completed_at, r.completed_at)
                              ELSE NULL END
      FROM remaining r
      WHERE t.company_id = r.company_id AND t.id = r.task_id;
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Restoring legacy forwarding sources requires reviewing assignment history and work recorded after the handoff.',
    );
  }
}
