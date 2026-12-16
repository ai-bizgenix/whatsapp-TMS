import { Injectable } from '@nestjs/common';
import { CoreService } from '../core/core.service';
import { readDashboardOverview } from './dashboard-overview';
import {
  employeeInCompanyDepartment,
  supervisedEmployee,
} from '../core/supervisor-scope';
import { taskDeletionAvailable } from '../task/task-visibility';
import {
  actionableTask,
  effectiveAssignmentDue,
  reschedulesAvailable,
  unfrozenAssignment,
} from '../task/task-reschedule-visibility';

// A task with several deadlines counts once, at the earliest deadline for
// unfinished, actionable work in the group. Unassigned tasks keep their due date.
function workloadDue(reschedules: boolean) {
  if (!reschedules) return 't.due_at';
  return `COALESCE((SELECT min(${effectiveAssignmentDue('work', 't')})
    FROM public.task_assignments work
    WHERE work.company_id = t.company_id AND work.task_id = t.id
      AND work.unassigned_at IS NULL AND work.status = 'IN_PROGRESS'
      AND ${unfrozenAssignment('work')}), t.due_at)`;
}

function departmentTaskCtes(liveTasks: string, reschedules: boolean) {
  return `visible_departments AS (
  SELECT id, company_id, name, subcategory_id FROM public.departments
  WHERE company_id = $1 AND ($2::uuid[] IS NULL OR id = ANY($2))
), department_tasks AS (
  SELECT t.id AS task_id, d.id AS department_id, t.status, ${workloadDue(reschedules)} AS due_at
  FROM public.tasks t JOIN visible_departments d ON d.company_id = t.company_id AND d.id = t.department_id
  WHERE t.company_id = $1 ${liveTasks}
  UNION ALL
  SELECT t.id, d.id, t.status, ${
    reschedules
      ? `min(${effectiveAssignmentDue('a', 't')}) FILTER (WHERE a.status = 'IN_PROGRESS' AND ${unfrozenAssignment('a')})`
      : 'min(t.due_at)'
  } AS due_at
  FROM public.tasks t
  JOIN public.task_assignments a ON a.company_id = t.company_id AND a.task_id = t.id AND a.unassigned_at IS NULL
  JOIN public.employees e ON e.company_id = a.company_id AND e.id = a.employee_id
  JOIN visible_departments d ON d.company_id = e.company_id
    AND ${employeeInCompanyDepartment('e', 'd.id')}
  WHERE t.company_id = $1 AND t.department_id IS NULL ${liveTasks}
    AND ($2::uuid[] IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.task_assignments x
      JOIN public.employees other ON other.company_id = x.company_id AND other.id = x.employee_id
      WHERE x.company_id = t.company_id AND x.task_id = t.id AND x.unassigned_at IS NULL
        AND x.employee_id <> $3 AND NOT (${supervisedEmployee('other', '$2')})
    ))
  GROUP BY t.id, d.id
  ${reschedules ? `HAVING bool_or(${unfrozenAssignment('a')} AND a.status = 'IN_PROGRESS') OR bool_and(${unfrozenAssignment('a')})` : ''}
)`;
}

type WorkloadStats = {
  total: number;
  counts: Record<'IN_PROGRESS' | 'COMPLETED', number>;
  overdue: number;
  dueToday: number;
};
type WorkloadRow = {
  id: string;
  name: string;
  kind: 'company' | 'subcategory' | 'central' | 'department' | 'unassigned';
  subcategoryId: string | null;
  stats: WorkloadStats;
};

@Injectable()
export class DashboardService {
  constructor(private readonly core: CoreService) {}

  async getOverview(auth: string, company: string) {
    const actor = await this.core.actor(auth);
    this.core.requireTaskManager(actor);
    return this.core.scoped(actor, company, false, (manager, scope) =>
      readDashboardOverview(manager, actor, scope),
    );
  }

  async getDashboard(auth: string, company: string) {
    const actor = await this.core.actor(auth);
    this.core.requireTaskManager(actor);
    return this.core.scoped(actor, company, false, async (db, scope) => {
      const liveTasks = (await taskDeletionAvailable(db))
        ? 'AND t.deleted_at IS NULL'
        : '';
      const reschedules = await reschedulesAvailable(db);
      const included = reschedules
        ? `AND (t.status = 'COMPLETED' OR ${actionableTask('t')})`
        : '';
      const departments = await db.query(
        `WITH ${departmentTaskCtes(liveTasks + ' ' + included, reschedules)}
         SELECT d.id, d.name, s.name AS "subcategoryName",
           count(t.task_id) FILTER (WHERE t.status = 'IN_PROGRESS')::int AS "inProgress",
           count(t.task_id) FILTER (WHERE t.status = 'COMPLETED')::int AS completed
         FROM visible_departments d
         LEFT JOIN public.subcategories s ON s.company_id = d.company_id AND s.id = d.subcategory_id
         LEFT JOIN department_tasks t ON t.department_id = d.id
         GROUP BY d.id, d.name, s.name ORDER BY lower(s.name) NULLS FIRST, lower(d.name), d.id`,
        [
          scope.companyId,
          scope.supervisorDepartmentIds ?? null,
          scope.employeeId,
        ],
      );

      const employees =
        actor.role === 'ADMIN'
          ? await db.query(
              `SELECT e.id, e.name,
               count(a.id) FILTER (WHERE a.status = 'IN_PROGRESS')::int AS "inProgress",
               count(a.id) FILTER (WHERE a.status = 'COMPLETED')::int AS completed
             FROM public.employees e
             LEFT JOIN public.task_assignments a ON a.company_id = e.company_id AND a.employee_id = e.id AND a.unassigned_at IS NULL
               ${reschedules ? `AND ${unfrozenAssignment('a')}` : ''}
             WHERE e.company_id = $1 GROUP BY e.id HAVING e.is_active OR count(a.id) > 0
             ORDER BY lower(e.name), e.id`,
              [scope.companyId],
            )
          : undefined;

      return {
        employee: {
          id: scope.employeeId ?? actor.id,
          name: actor.display_name,
          email: actor.email,
          active: true,
          roles: [actor.role],
        },
        companyId: scope.companyId,
        departments,
        ...(employees ? { employees } : {}),
      };
    });
  }

  async getCompanyWorkload(auth: string, company: string) {
    const actor = await this.core.actor(auth);
    return this.core.scoped(actor, company, true, async (db, scope) => {
      const liveTasks = (await taskDeletionAvailable(db))
        ? 'AND t.deleted_at IS NULL'
        : '';
      const reschedules = await reschedulesAvailable(db);
      const included = reschedules
        ? `AND (t.status = 'COMPLETED' OR ${actionableTask('t')})`
        : '';
      const [companyRow, ...rows]: WorkloadRow[] = await db.query(
        `WITH ${departmentTaskCtes(liveTasks + ' ' + included, reschedules)},
         company_tasks AS (
           SELECT t.id, t.status, ${workloadDue(reschedules)} AS due_at
           FROM public.tasks t WHERE t.company_id = $1 ${liveTasks} ${included}
         ), unassigned_tasks AS (
           SELECT t.id, t.due_at FROM company_tasks t
           WHERE NOT EXISTS (SELECT 1 FROM department_tasks d WHERE d.task_id = t.id)
         ), groups AS (
           SELECT 'company' AS kind, $1::uuid AS id, ''::text AS name, NULL::uuid AS subcategory_id
           UNION ALL
           SELECT 'subcategory', id, name, NULL::uuid FROM public.subcategories WHERE company_id = $1
           UNION ALL
           SELECT 'central', $1, 'Central departments', NULL::uuid
           WHERE EXISTS (SELECT 1 FROM visible_departments WHERE subcategory_id IS NULL)
           UNION ALL
           SELECT 'department', id, name, subcategory_id FROM visible_departments
           UNION ALL
           SELECT 'unassigned', $1, 'Tasks without a department', NULL::uuid
           WHERE EXISTS (SELECT 1 FROM unassigned_tasks)
         ), group_tasks AS (
           SELECT 'company' AS kind, $1::uuid AS group_id, id AS task_id, due_at FROM company_tasks
           UNION ALL
           SELECT CASE WHEN d.subcategory_id IS NULL THEN 'central' ELSE 'subcategory' END,
             COALESCE(d.subcategory_id, $1), t.task_id, min(t.due_at)
           FROM department_tasks t JOIN visible_departments d ON d.id = t.department_id
           GROUP BY d.subcategory_id, t.task_id
           UNION ALL
           SELECT 'department', department_id, task_id, due_at FROM department_tasks
           UNION ALL
           SELECT 'unassigned', $1, id, due_at FROM unassigned_tasks
         ), cutoff AS (
           SELECT (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + interval '1 day')
             AT TIME ZONE 'Asia/Kolkata' AS tomorrow
         )
         SELECT g.kind, g.id, g.name, g.subcategory_id AS "subcategoryId",
           jsonb_build_object(
             'total', count(t.id)::int,
             'counts', jsonb_build_object(
               'IN_PROGRESS', count(*) FILTER (WHERE t.status = 'IN_PROGRESS')::int,
               'COMPLETED', count(*) FILTER (WHERE t.status = 'COMPLETED')::int
             ),
             'overdue', count(*) FILTER (WHERE t.status <> 'COMPLETED' AND link.due_at < now())::int,
             'dueToday', count(*) FILTER (
               WHERE t.status <> 'COMPLETED' AND link.due_at >= now() AND link.due_at < cutoff.tomorrow
             )::int
           ) AS stats
         FROM groups g CROSS JOIN cutoff
         LEFT JOIN group_tasks link ON link.kind = g.kind AND link.group_id = g.id
         LEFT JOIN company_tasks t ON t.id = link.task_id
         GROUP BY g.kind, g.id, g.name, g.subcategory_id
         ORDER BY (g.kind = 'company') DESC, (g.kind = 'subcategory') DESC, lower(g.name), g.id`,
        [scope.companyId, null, null],
      );
      const departments = rows.filter(({ kind }) => kind === 'department');
      return {
        companyId: scope.companyId,
        stats: companyRow.stats,
        groups: rows
          .filter(({ kind }) => kind !== 'department')
          .map(({ id, name, kind, stats }) => ({
            id: kind === 'subcategory' ? id : kind,
            name,
            stats,
            departments: departments
              .filter(({ subcategoryId }) =>
                kind === 'central'
                  ? subcategoryId === null
                  : kind === 'subcategory' && subcategoryId === id,
              )
              .map(({ id, name, stats }) => ({ id, name, stats })),
          })),
      };
    });
  }
}
