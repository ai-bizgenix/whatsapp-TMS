import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { id, type Actor, type WorkScope } from '../core/core.service';
import { databasePage, type DatabasePage } from '../core/database-page';
import { TaskService } from '../task/task.service';
import {
  effectiveAssignmentDue,
  unfrozenAssignment,
} from '../task/task-reschedule-visibility';
import {
  cursorBinding,
  validatePagination,
  type DashboardPagination,
} from './dashboard-cursor';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';

export type DashboardView =
  | 'ALL'
  | 'MY_TASKS'
  | 'ASSIGNED_TASKS'
  | 'FROM_ADMIN'
  | 'FROM_SUPERVISOR'
  | 'ALL_MY_TASKS';
export type DashboardFilter = {
  // Internal ISO calendar date; command parsing belongs to a later phase.
  date?: string;
  status?: 'ALL' | 'PENDING' | 'COMPLETED';
  view?: DashboardView;
  subcategoryId?: string | null;
  departmentId?: string | null;
};
export type DashboardTask = {
  id: string;
  referenceId: string;
  title: string;
  description: string;
  companyId: string;
  companyName?: string;
  departmentId: string | null;
  departmentName?: string | null;
  subcategoryId: string | null;
  subcategoryName?: string | null;
  status: 'IN_PROGRESS' | 'COMPLETED';
  createdAt: Date;
  dueDate: Date | null;
  assignedEmployeeIds: string[];
  creatorId: string;
  originalAssignerId: string | null;
  assignments: {
    assignmentId: string;
    employeeId: string;
    employeeName: string;
    assignedById: string;
    assignedByName: string;
    assignedByRole: string | null;
    status: DashboardTask['status'];
  }[];
};
type Counts = {
  total: number;
  pending: number;
  inProgress: number;
  completed: number;
};

export function dashboardDay(date?: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  const selected =
    date === undefined
      ? `${part('year')}-${part('month')}-${part('day')}`
      : date;
  if (
    typeof selected !== 'string' ||
    !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(selected)
  )
    throw new BadRequestException(
      'Choose a valid dashboard date (YYYY-MM-DD).',
    );
  const calendar = new Date(selected + 'T00:00:00Z');
  if (
    !Number.isFinite(calendar.valueOf()) ||
    calendar.toISOString().slice(0, 10) !== selected
  )
    throw new BadRequestException(
      'Choose a valid dashboard date (YYYY-MM-DD).',
    );
  const start = new Date(selected + 'T00:00:00+05:30');
  return {
    date: selected,
    start: start.toISOString(),
    end: new Date(start.valueOf() + 86_400_000).toISOString(),
  };
}

// Preserve the fields used in existing WhatsApp dashboard replies.
const countColumns = `count(t.id)::int AS total,
  0 AS pending,
  count(t.id) FILTER (WHERE t.status = 'IN_PROGRESS')::int AS "inProgress",
  count(t.id) FILTER (WHERE t.status = 'COMPLETED')::int AS completed`;

@Injectable()
export class WhatsAppDashboardService {
  constructor(
    private readonly access: WhatsAppDashboardAccessService,
    private readonly tasks: TaskService,
  ) {}

  async companies(number: string, filters: DashboardFilter = {}) {
    const selected = { ...filters, date: dashboardDay(filters.date).date };
    return this.access.allCompanies(number, async (manager, scope, actor) => ({
      companyId: scope.companyId,
      companyName: scope.companyName,
      ...(await this.count(
        manager,
        await this.query(manager, scope, actor, selected),
      )),
    }));
  }

  async summary(
    number: string,
    company: string,
    filters: DashboardFilter = {},
  ): Promise<Counts> {
    return this.access.scoped(number, company, async (manager, scope, actor) =>
      this.count(manager, await this.query(manager, scope, actor, filters)),
    );
  }

  async subcategories(
    number: string,
    company: string,
    filters: DashboardFilter = {},
  ) {
    return this.access.scoped(
      number,
      company,
      async (manager, scope, actor) => {
        if (actor.role !== 'ADMIN') throw new ForbiddenException();
        const query = await this.query(manager, scope, actor, filters);
        const tenant = '$' + (query.parameters.length + 1);
        return manager.query(
          `WITH filtered AS (${query.sql})
        SELECT s.id, s.name, ${countColumns} FROM public.subcategories s
        LEFT JOIN filtered t ON t."subcategoryId" = s.id
        WHERE s.company_id = ${tenant} GROUP BY s.id, s.name ORDER BY lower(s.name), s.id`,
          [...query.parameters, scope.companyId],
        );
      },
    );
  }

  async departments(
    number: string,
    company: string,
    subcategory: string,
    filters: DashboardFilter = {},
  ) {
    const subcategoryId = id(subcategory);
    return this.access.scoped(
      number,
      company,
      async (manager, scope, actor) => {
        if (actor.role !== 'ADMIN') throw new ForbiddenException();
        const query = await this.query(manager, scope, actor, {
          ...filters,
          subcategoryId,
        });
        const offset = query.parameters.length;
        return manager.query(
          `WITH filtered AS (${query.sql})
        SELECT d.id, d.name, d.is_active AS active, ${countColumns} FROM public.departments d
        LEFT JOIN filtered t ON t."departmentId" = d.id
        WHERE d.company_id = $${offset + 1} AND d.subcategory_id = $${offset + 2}
        GROUP BY d.id, d.name, d.is_active ORDER BY lower(d.name), d.id`,
          [...query.parameters, scope.companyId, subcategoryId],
        );
      },
    );
  }

  async hierarchyPage(
    number: string,
    company: string,
    level: 'SUBCATEGORIES' | 'DEPARTMENTS',
    filters: DashboardFilter,
    page = 1,
  ) {
    if (!Number.isSafeInteger(page) || page < 1)
      throw new BadRequestException('Invalid pagination.');
    return this.access.scoped(
      number,
      company,
      async (manager, scope, actor) => {
        if (actor.role !== 'ADMIN') throw new ForbiddenException();
        let parentName: string | undefined;
        if (level === 'DEPARTMENTS') {
          if (filters.subcategoryId === undefined)
            throw new NotFoundException();
          if (filters.subcategoryId === null) parentName = 'Uncategorized';
          else {
            const [parent] = await manager.query(
              'SELECT name FROM public.subcategories WHERE company_id=$1 AND id=$2',
              [scope.companyId, id(filters.subcategoryId)],
            );
            if (!parent) throw new NotFoundException();
            parentName = parent.name;
          }
        }
        const query = await this.query(manager, scope, actor, filters);
        const n = query.parameters.length;
        const subcategories = level === 'SUBCATEGORIES';
        const sql = `WITH filtered AS (${query.sql})
        SELECT unit.id, unit.name, 0 AS __group, ${countColumns}
        FROM public.${subcategories ? 'subcategories' : 'departments'} unit
        LEFT JOIN filtered t ON t."${subcategories ? 'subcategoryId' : 'departmentId'}" = unit.id
        WHERE unit.company_id=$${n + 1}
          ${subcategories ? '' : `AND unit.subcategory_id IS NOT DISTINCT FROM $${n + 2}::uuid`}
        GROUP BY unit.id, unit.name
        UNION ALL
        SELECT NULL::uuid AS id, '${subcategories ? 'Uncategorized' : 'No department'}'::text AS name,
          1 AS __group, ${countColumns} FROM filtered t
        WHERE t."${subcategories ? 'subcategoryId' : 'departmentId'}" IS NULL
          ${subcategories ? '' : filters.subcategoryId === null ? '' : 'AND false'}
        HAVING count(t.id) > 0`;
        const result = await databasePage<
          { id: string | null; name: string } & Counts
        >(
          manager,
          sql,
          [
            ...query.parameters,
            scope.companyId,
            ...(subcategories ? [] : [filters.subcategoryId]),
          ],
          '__group, lower(name), id',
          { page, perPage: 5 },
        );
        return { ...result, parentName };
      },
    );
  }

  async list(
    number: string,
    company: string,
    filters: DashboardFilter = {},
    page = 1,
  ): Promise<DatabasePage<DashboardTask>> {
    if (!Number.isSafeInteger(page) || page < 1)
      throw new BadRequestException('Invalid pagination.');
    return this.access.scoped(
      number,
      company,
      async (manager, scope, actor) => {
        const query = await this.query(manager, scope, actor, filters);
        return databasePage<DashboardTask>(
          manager,
          query.sql,
          query.parameters,
          '"createdAt" DESC, id',
          { page, perPage: 5 },
        );
      },
    );
  }

  async cursorPage(
    number: string,
    company: string | undefined,
    filters: DashboardFilter,
    page = 1,
    pagination?: DashboardPagination,
  ): Promise<
    DatabasePage<DashboardTask> & { pagination: DashboardPagination }
  > {
    if (!Number.isSafeInteger(page) || page < 1) throw new NotFoundException();
    const identity = await this.access.resolve(number);
    const companies = identity.memberships.map((m) => m.companyId).sort();
    if (
      (identity.actor.role === 'ADMIN') !== (company !== undefined) ||
      (company !== undefined && !companies.includes(id(company)))
    )
      throw new NotFoundException();
    const selected = { ...filters, date: dashboardDay(filters.date).date };
    const binding = cursorBinding([
      number,
      identity.actor.id,
      identity.actor.role,
      identity.actor.auth_version,
      companies,
      company ?? null,
      selected.date,
      selected.status ?? 'ALL',
      selected.view,
      selected.subcategoryId ?? null,
      selected.departmentId ?? null,
      ...(selected.subcategoryId === null || selected.departmentId === null
        ? [selected.subcategoryId === null, selected.departmentId === null]
        : []),
    ]);
    if (pagination) {
      validatePagination(pagination, page);
      if (pagination.binding !== binding) throw new NotFoundException();
    } else if (page !== 1) throw new NotFoundException();
    const anchors = pagination?.anchors ?? [null];
    const anchor = anchors[page - 1];
    const read = async (
      manager: EntityManager,
      scope: WorkScope,
      actor: Actor,
    ) => {
      if (
        actor.id !== identity.actor.id ||
        actor.role !== identity.actor.role ||
        actor.auth_version !== identity.actor.auth_version
      )
        throw new ForbiddenException();
      const query = await this.query(manager, scope, actor, selected);
      const counts = await this.count(manager, query);
      const n = query.parameters.length;
      const rows: (DashboardTask & { __cursorTime: string })[] =
        await manager.query(
          `SELECT item.*, to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "__cursorTime"
        FROM (${query.sql}) item
        ${anchor ? `WHERE ("createdAt" < $${n + 1}::timestamptz OR ("createdAt" = $${n + 1}::timestamptz AND id > $${n + 2}::uuid))` : ''}
        ORDER BY "createdAt" DESC, id ASC LIMIT 6`,
          [...query.parameters, ...(anchor ? [anchor.time, anchor.id] : [])],
        );
      return { companyId: scope.companyId, rows, total: counts.total };
    };
    const groups = company
      ? [await this.access.scoped(number, company, read)]
      : await this.access.allCompanies(number, read);
    if (
      !company &&
      JSON.stringify(groups.map((g) => g.companyId).sort()) !==
        JSON.stringify(companies)
    )
      throw new NotFoundException();
    const candidates = groups
      .flatMap((g) => g.rows)
      .sort((a, b) =>
        a.__cursorTime === b.__cursorTime
          ? a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0
          : a.__cursorTime > b.__cursorTime
            ? -1
            : 1,
      );
    const items = candidates.slice(0, 5);
    const last = items.at(-1);
    return {
      items,
      page,
      perPage: 5,
      total: groups.reduce((sum, g) => sum + g.total, 0),
      pagination: {
        binding,
        anchors,
        ...(candidates.length > 5 && last
          ? { next: { time: last.__cursorTime, id: last.id } }
          : {}),
      } as DashboardPagination,
    };
  }

  async detail(
    number: string,
    company: string,
    task: string,
    filters: DashboardFilter = {},
  ): Promise<DashboardTask> {
    const taskId = id(task);
    return this.access.scoped(
      number,
      company,
      async (manager, scope, actor) => {
        const query = await this.query(manager, scope, actor, filters);
        const [item] = await manager.query(
          `SELECT * FROM (${query.sql}) detail WHERE id = $${query.parameters.length + 1}`,
          [...query.parameters, taskId],
        );
        if (!item) throw new NotFoundException('Task not found.');
        return item;
      },
    );
  }

  private async count(
    manager: EntityManager,
    query: { sql: string; parameters: unknown[] },
  ): Promise<Counts> {
    const [counts] = await manager.query(
      `SELECT ${countColumns} FROM (${query.sql}) t`,
      query.parameters,
    );
    return counts;
  }

  private async query(
    manager: EntityManager,
    scope: WorkScope,
    actor: Actor,
    filters: DashboardFilter,
  ) {
    const day = dashboardDay(filters.date);
    const view =
      filters.view ??
      (actor.role === 'ADMIN'
        ? 'ALL'
        : actor.role === 'SUPERVISOR'
          ? 'MY_TASKS'
          : 'ALL_MY_TASKS');
    const allowed: Record<Actor['role'], DashboardView[]> = {
      ADMIN: ['ALL'],
      SUPERVISOR: ['MY_TASKS', 'ASSIGNED_TASKS'],
      EMPLOYEE: ['FROM_ADMIN', 'FROM_SUPERVISOR', 'ALL_MY_TASKS'],
    };
    if (!allowed[actor.role]?.includes(view))
      throw new ForbiddenException('Dashboard view unavailable.');
    const status = filters.status ?? 'ALL';
    if (!['ALL', 'PENDING', 'COMPLETED'].includes(status))
      throw new BadRequestException('Invalid dashboard status.');
    const subcategory =
      filters.subcategoryId == null ? null : id(filters.subcategoryId);
    const department =
      filters.departmentId == null ? null : id(filters.departmentId);
    if (
      (filters.subcategoryId === null || filters.departmentId === null) &&
      actor.role !== 'ADMIN'
    )
      throw new ForbiddenException();
    if (filters.departmentId === null && filters.subcategoryId !== null)
      throw new BadRequestException(
        'Choose Uncategorized for tasks without a department.',
      );
    if (subcategory) {
      const [match] = await manager.query(
        'SELECT id FROM public.subcategories WHERE company_id = $1 AND id = $2',
        [scope.companyId, subcategory],
      );
      if (!match) throw new NotFoundException('Subcategory not found.');
    }
    if (department) {
      const [match] = await manager.query(
        `SELECT id FROM public.departments WHERE company_id = $1 AND id = $2 AND ${filters.subcategoryId === null ? 'subcategory_id IS NULL AND $3::uuid IS NULL' : '($3::uuid IS NULL OR subcategory_id = $3)'}`,
        [scope.companyId, department, subcategory],
      );
      if (!match) throw new NotFoundException('Department not found.');
    }
    const work =
      actor.role === 'SUPERVISOR'
        ? view === 'MY_TASKS'
          ? 'mine'
          : 'team'
        : undefined;
    const base = await this.tasks.dashboardReadQuery(manager, scope, work);
    const reschedules = base.reschedulesAvailable;
    const parameters: unknown[] = [...base.parameters];
    const bind = (value: unknown) => {
      parameters.push(value);
      return '$' + parameters.length;
    };
    const conditions = [
      `visible."createdAt" >= ${bind(day.start)}::timestamptz`,
      `visible."createdAt" < ${bind(day.end)}::timestamptz`,
    ];
    // Preserve the existing read command and stored navigation payloads.
    if (status === 'PENDING') conditions.push(`visible.status = 'IN_PROGRESS'`);
    if (status === 'COMPLETED') conditions.push(`visible.status = 'COMPLETED'`);
    if (subcategory)
      conditions.push(`d.subcategory_id = ${bind(subcategory)}::uuid`);
    if (filters.subcategoryId === null)
      conditions.push('d.subcategory_id IS NULL');
    if (department)
      conditions.push(`visible."departmentId" = ${bind(department)}::uuid`);
    if (filters.departmentId === null)
      conditions.push('visible."departmentId" IS NULL');
    if (view === 'ASSIGNED_TASKS') {
      // Each live assignment retains its own actor, even when another person edits the roster.
      conditions.push(`EXISTS (SELECT 1 FROM public.task_assignments current_assignment
        JOIN public.company_memberships recipient ON recipient.company_id = current_assignment.company_id AND recipient.employee_id = current_assignment.employee_id
        WHERE current_assignment.company_id = visible."companyId" AND current_assignment.task_id = visible.id
          AND current_assignment.unassigned_at IS NULL AND current_assignment.assigned_by_user_id = ${bind(actor.id)}::uuid
          ${reschedules ? `AND ${unfrozenAssignment('current_assignment')}` : ''}
          AND current_assignment.employee_id = ANY(visible."assignedEmployeeIds") AND recipient.role = 'EMPLOYEE')`);
    }
    if (view === 'FROM_ADMIN' || view === 'FROM_SUPERVISOR') {
      // History does not snapshot roles. Classify by the recorded actor's current company role.
      // Missing/inconsistent actor memberships are excluded from role groups, not guessed from creator.
      conditions.push(`EXISTS (SELECT 1 FROM public.task_assignments current_assignment
        JOIN public.company_memberships assigner ON assigner.company_id = current_assignment.company_id AND assigner.user_id = current_assignment.assigned_by_user_id
        JOIN public.users assigning_user ON assigning_user.id = assigner.user_id AND assigning_user.role = assigner.role
        WHERE current_assignment.company_id = visible."companyId" AND current_assignment.task_id = visible.id
          AND current_assignment.unassigned_at IS NULL AND current_assignment.employee_id = ${bind(scope.employeeId)}::uuid
          ${reschedules ? `AND ${unfrozenAssignment('current_assignment')}` : ''}
          AND assigner.role = ${bind(view === 'FROM_ADMIN' ? 'ADMIN' : 'SUPERVISOR')}::public.application_role)`);
    }
    return {
      sql: `SELECT visible.id, visible."referenceId", visible.title, visible.description,
        visible."companyId", visible."companyName", visible."departmentId", visible."departmentName",
        d.subcategory_id AS "subcategoryId", subcategory.name AS "subcategoryName", visible.status,
        visible."createdAt", ${reschedules && view === 'ASSIGNED_TASKS' ? 'roster.due_at AS "dueDate"' : 'visible."dueDate"'}, visible."creatorId", visible."creatorName",
        visible."originalAssignerId", visible."originalAssignerName",
        roster.ids AS "assignedEmployeeIds", roster.people AS assignments
        FROM (${base.sql}) visible
        LEFT JOIN public.departments d ON d.company_id = visible."companyId" AND d.id = visible."departmentId"
        LEFT JOIN public.subcategories subcategory ON subcategory.company_id = d.company_id AND subcategory.id = d.subcategory_id
        CROSS JOIN LATERAL (
          SELECT COALESCE(array_agg(a.employee_id ORDER BY e.name, a.id), ARRAY[]::uuid[]) AS ids,
            ${
              reschedules
                ? `COALESCE(min(${effectiveAssignmentDue('a', 't')}) FILTER (WHERE a.status = 'IN_PROGRESS'),
              min(${effectiveAssignmentDue('a', 't')})) AS due_at,`
                : ''
            }
            COALESCE(jsonb_agg(jsonb_build_object(
              'assignmentId', a.id, 'employeeId', a.employee_id, 'employeeName', e.name,
              'assignedById', a.assigned_by_user_id, 'assignedByName', actor.display_name,
              'assignedByRole', membership.role, 'status', a.status
              ${reschedules ? `, 'dueDate', ${effectiveAssignmentDue('a', 't')}` : ''}
            ) ORDER BY e.name, a.id), '[]'::jsonb) AS people
          FROM public.task_assignments a
          ${reschedules ? 'JOIN public.tasks t ON t.company_id = a.company_id AND t.id = a.task_id' : ''}
          JOIN public.employees e ON e.company_id = a.company_id AND e.id = a.employee_id
          JOIN public.users actor ON actor.id = a.assigned_by_user_id
          LEFT JOIN public.company_memberships membership ON membership.company_id = a.company_id
            AND membership.user_id = actor.id AND membership.role = actor.role
          WHERE a.company_id = visible."companyId" AND a.task_id = visible.id AND a.unassigned_at IS NULL
            ${reschedules ? `AND ${unfrozenAssignment('a')}` : ''}
            AND a.employee_id = ANY(visible."assignedEmployeeIds")
            ${
              view === 'ASSIGNED_TASKS'
                ? `AND a.assigned_by_user_id = ${bind(actor.id)}::uuid AND EXISTS (
              SELECT 1 FROM public.company_memberships recipient WHERE recipient.company_id = a.company_id
                AND recipient.employee_id = a.employee_id AND recipient.role = 'EMPLOYEE')`
                : ''
            }
        ) roster
        WHERE ${conditions.join(' AND ')}`,
      parameters,
    };
  }
}
