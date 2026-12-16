import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskService } from '../task/task.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import {
  WhatsAppDashboardService,
  dashboardDay,
  type DashboardFilter,
} from './whatsapp-dashboard.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('dashboard day boundaries', () => {
  it('defaults to the India date even before midnight UTC', () => {
    expect(dashboardDay(undefined, new Date('2026-11-30T20:00:00Z'))).toEqual({
      date: '2026-12-01',
      start: '2026-11-30T18:30:00.000Z',
      end: '2026-12-01T18:30:00.000Z',
    });
  });
  it('handles leap and year boundaries', () => {
    expect(dashboardDay('2028-02-29').end).toBe('2028-02-29T18:30:00.000Z');
    expect(dashboardDay('2026-12-31').end).toBe('2026-12-31T18:30:00.000Z');
  });
  it.each([
    '2026-02-29',
    '2026-04-31',
    '2026-13-01',
    '0000-01-01',
    '01-12-2026',
    '2026-12-01T00:00:00Z',
    '',
  ])('rejects invalid date %s', (date) => {
    expect(() => dashboardDay(date)).toThrow(BadRequestException);
  });
});

describe('dashboard scoped query contract', () => {
  const company = '00000000-0000-4000-8000-000000000001';
  const user = '00000000-0000-4000-8000-000000000002';
  const employee = '00000000-0000-4000-8000-000000000003';
  const department = '00000000-0000-4000-8000-000000000004';
  const subcategory = '00000000-0000-4000-8000-000000000005';
  const task = '00000000-0000-4000-8000-000000000006';
  const phone = '+919000000001';
  const day = { date: '2026-12-01' };
  let actor: Actor;
  let scope: WorkScope;
  let manager: EntityManager;
  let query: jest.Mock;
  let access: WhatsAppDashboardAccessService;
  let service: WhatsAppDashboardService;
  let rows: unknown[];
  let hierarchyExists: boolean;
  let importanceAvailable: boolean;
  let reschedulesAvailable: boolean;
  let tasks: TaskService;

  beforeEach(() => {
    actor = {
      id: user,
      role: 'ADMIN',
      display_name: 'Actor',
      email: 'fixture@example.test',
      auth_version: 1,
    };
    scope = { companyId: company, companyName: 'Company', employeeId: null };
    hierarchyExists = true;
    importanceAvailable = false;
    reschedulesAvailable = false;
    rows = [{ total: 0, pending: 0, inProgress: 0, completed: 0 }];
    query = jest.fn(async (sql: string) => {
      if (sql.includes('pg_catalog.pg_attribute'))
        return [{ importanceAvailable, reschedulesAvailable }];
      if (sql.startsWith('SELECT id FROM public.'))
        return hierarchyExists ? [{ id: department }] : [];
      return rows;
    });
    manager = { query } as unknown as EntityManager;
    access = new WhatsAppDashboardAccessService(new CoreService());
    jest
      .spyOn(access, 'scoped')
      .mockImplementation(async (_number, _company, read) =>
        read(manager, scope, actor),
      );
    jest
      .spyOn(access, 'allCompanies')
      .mockImplementation(async (_number, read) => [
        await read(manager, scope, actor),
      ]);
    tasks = new TaskService(new CoreService());
    service = new WhatsAppDashboardService(access, tasks);
  });

  afterEach(() => jest.restoreAllMocks());

  function asRole(role: Actor['role']) {
    actor.role = role;
    scope.employeeId = role === 'ADMIN' ? null : employee;
    scope.supervisorDepartmentIds =
      role === 'SUPERVISOR' ? [department] : undefined;
  }

  const request = () => query.mock.calls.at(-1) as [string, unknown[]];

  it('checks exact issued assignments and their effective deadlines in the Supervisor roster', async () => {
    reschedulesAvailable = true;
    asRole('SUPERVISOR');
    await service.summary(phone, company, { ...day, view: 'ASSIGNED_TASKS' });
    const [sql] = request();
    expect(sql).toContain('hold_request.assignment_id = current_assignment.id');
    expect(sql).toContain('hold_request.assignment_id = a.id');
    expect(sql).toContain('roster.due_at AS "dueDate"');
    expect(sql).toContain(
      "'dueDate', COALESCE(a.rescheduled_due_at, t.due_at)",
    );
  });

  it.each([false, true])(
    'queries the dashboard without priority with importance storage available = %s',
    async (available) => {
      importanceAvailable = available;
      await service.summary(phone, company, day);
      const [sql] = request();
      expect(
        query.mock.calls.map(([statement]) => statement).join('\n'),
      ).not.toMatch(/\bpriority\b/i);
      expect(sql).toContain(
        `${available ? 't.is_important' : 'false'} AS "isImportant"`,
      );
    },
  );

  it('filters created timestamps with inclusive/exclusive India boundaries independently of due dates', async () => {
    await service.summary(phone, company, day);
    const [sql, values] = request();
    expect(sql).toMatch(/visible\."createdAt" >= \$\d+::timestamptz/);
    expect(sql).toMatch(/visible\."createdAt" < \$\d+::timestamptz/);
    expect(values.slice(-2)).toEqual([
      '2026-11-30T18:30:00.000Z',
      '2026-12-01T18:30:00.000Z',
    ]);
    // Web due-date predicates remain in the shared base, with null bind values.
    expect(values[5]).toBeNull();
    expect(values[12]).toBeNull();
  });

  it.each([
    ['PENDING', "visible.status = 'IN_PROGRESS'"],
    ['COMPLETED', "visible.status = 'COMPLETED'"],
  ] as const)('uses the exact %s status group', async (status, condition) => {
    await service.summary(phone, company, { ...day, status });
    expect(request()[0]).toContain(condition);
  });

  it('keeps personal status and includes scoped handoffs in Supervisor MY TASKS', async () => {
    asRole('SUPERVISOR');
    await service.summary(phone, company, { ...day, view: 'MY_TASKS' });
    const [sql, values] = request();
    expect(values[1]).toBe(employee);
    expect(sql).toContain(
      'AND (visibility.own_assignment OR visibility.forwarded_by_me)',
    );
    expect(sql).toContain(
      'OR x.employee_id = $2 OR visibility.forwarded_by_me',
    );
    expect(sql).toContain(
      'OR visibility.forwarded_by_me THEN t.status ELSE a.status END',
    );
    expect(sql).toContain('x.unassigned_at IS NULL');
  });

  it('restricts Supervisor ASSIGNED TASKS to their live employee assignments, not another actor or creator', async () => {
    asRole('SUPERVISOR');
    await service.summary(phone, company, { ...day, view: 'ASSIGNED_TASKS' });
    const [sql, values] = request();
    const gate = sql.slice(
      sql.indexOf(
        'EXISTS (SELECT 1 FROM public.task_assignments current_assignment',
      ),
    );
    expect(sql).toContain(
      'AND NOT (visibility.own_assignment OR visibility.forwarded_by_me)',
    );
    expect(gate).toMatch(
      /current_assignment.assigned_by_user_id = \$\d+::uuid/,
    );
    expect(gate).toContain('current_assignment.unassigned_at IS NULL');
    expect(gate).toContain("recipient.role = 'EMPLOYEE'");
    expect(gate).not.toContain('created_by_user_id');
    expect(gate).not.toContain('task_assignment_history');
    expect(values.filter((value) => value === user)).toHaveLength(2);
    // A shared task can qualify once, but its dashboard roster excludes other assigners.
    expect(sql).toMatch(/AND a.assigned_by_user_id = \$\d+::uuid/);
  });

  it.each(['FROM_ADMIN', 'FROM_SUPERVISOR'] as const)(
    'groups Employee %s by their current assignment actor even when creator differs',
    async (view) => {
      asRole('EMPLOYEE');
      await service.summary(phone, company, { ...day, view });
      const [sql, values] = request();
      const gate = sql.slice(
        sql.indexOf(
          'EXISTS (SELECT 1 FROM public.task_assignments current_assignment',
        ),
      );
      expect(gate).toContain(
        'assigner.user_id = current_assignment.assigned_by_user_id',
      );
      expect(gate).toContain('assigning_user.role = assigner.role');
      expect(gate).toContain('current_assignment.unassigned_at IS NULL');
      expect(gate).not.toContain('created_by_user_id');
      expect(gate).not.toContain('original_assigner_user_id');
      expect(values.at(-1)).toBe(
        view === 'FROM_ADMIN' ? 'ADMIN' : 'SUPERVISOR',
      );
      expect(values[1]).toBe(employee);
    },
  );

  it('does not infer one global current actor from the latest roster history when assignments are retained or re-added', async () => {
    asRole('EMPLOYEE');
    await service.summary(phone, company, { ...day, view: 'ALL_MY_TASKS' });
    const sql = request()[0];
    expect(sql).not.toContain(
      'EXISTS (SELECT 1 FROM public.task_assignments current_assignment',
    );
    expect(sql).toContain("'assignedById', a.assigned_by_user_id");
    expect(sql).toContain('a.unassigned_at IS NULL');
    expect(sql).toContain('a.employee_id = ANY(visible."assignedEmployeeIds")');
    expect(sql).toContain('visible."creatorId"');
    expect(sql).toContain('visible."originalAssignerId"');
  });

  it.each([
    ['EMPLOYEE', 'ALL'],
    ['EMPLOYEE', 'ASSIGNED_TASKS'],
    ['SUPERVISOR', 'FROM_ADMIN'],
    ['ADMIN', 'MY_TASKS'],
  ] as const)('rejects %s requesting %s', async (role, view) => {
    asRole(role);
    await expect(
      service.summary(phone, company, { ...day, view }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('keeps company scope on base, hierarchy, and current assignment joins', async () => {
    asRole('EMPLOYEE');
    await service.summary(phone, company, { ...day, view: 'FROM_ADMIN' });
    const [sql, values] = request();
    expect(values[0]).toBe(company);
    expect(sql).toContain('WHERE t.company_id = $1');
    expect(sql).toContain('d.company_id = visible."companyId"');
    expect(sql).toContain(
      'current_assignment.company_id = visible."companyId"',
    );
    expect(sql).not.toMatch(
      /DISABLE ROW LEVEL SECURITY|row_security\s*=\s*off/i,
    );
  });

  it('returns empty pages and caps a requested page through the existing database pagination utility', async () => {
    rows = [{ __total: 0, __page: 1, id: null }];
    await expect(service.list(phone, company, day, 20)).resolves.toEqual({
      items: [],
      total: 0,
      page: 1,
      perPage: 5,
    });
    expect(request()[1].slice(-2)).toEqual([5, 20]);
    expect(request()[0]).toContain('"createdAt" DESC, id');
    expect(request()[0]).toContain('LEAST(');
  });

  it('retains deterministic five-item pagination for multiple-assignee tasks without joining them into duplicate task rows', async () => {
    rows = Array.from({ length: 5 }, (_, i) => ({
      __total: 12,
      __page: 2,
      id: String(i),
    }));
    const page = await service.list(phone, company, day, 2);
    expect(page.items).toHaveLength(5);
    expect(page.total).toBe(12);
    expect(page.page).toBe(2);
    expect(request()[0]).toContain('jsonb_agg');
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects invalid page %s', async (page) => {
    await expect(
      service.list(phone, company, day, page),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('uses the same filters for counts, pages and details and rejects a task absent from that scope', async () => {
    const filters: DashboardFilter = { ...day, status: 'PENDING' };
    await service.summary(phone, company, filters);
    const summarySql = request()[0];
    rows = [{ __total: 0, __page: 1, id: null }];
    await service.list(phone, company, filters);
    expect(request()[0]).toContain(
      summarySql.slice(summarySql.indexOf('FROM (') + 6, -3),
    );
    rows = [];
    await expect(
      service.detail(phone, company, task, filters),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(request()[1].at(-1)).toBe(task);
    expect(request()[0]).toContain("visible.status = 'IN_PROGRESS'");
  });

  it('provides company counts without a new unscoped task scan', async () => {
    const result = await service.companies(phone, day);
    expect(result).toEqual([
      {
        companyId: company,
        companyName: 'Company',
        total: 0,
        pending: 0,
        inProgress: 0,
        completed: 0,
      },
    ]);
    expect(access.allCompanies).toHaveBeenCalledWith(
      phone,
      expect.any(Function),
    );
  });

  it('queries the Admin hierarchy with consistent filters and tenant-bound IDs', async () => {
    await service.subcategories(phone, company, day);
    expect(request()[0]).toContain('s.company_id = $');
    expect(request()[0]).toContain('LEFT JOIN filtered');
    await service.departments(phone, company, subcategory, day);
    expect(request()[1].slice(-2)).toEqual([company, subcategory]);
    expect(request()[0]).toContain('d.subcategory_id = $');
  });

  it('rejects foreign or mismatched hierarchy IDs instead of trusting inbound selections', async () => {
    hierarchyExists = false;
    await expect(
      service.summary(phone, company, { ...day, subcategoryId: subcategory }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.summary(phone, company, { ...day, departmentId: department }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('keeps hierarchy browsing Admin-only', async () => {
    asRole('EMPLOYEE');
    await expect(
      service.subcategories(phone, company, day),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.departments(phone, company, subcategory, day),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects invalid status rather than broadening the query', async () => {
    await expect(
      service.summary(phone, company, {
        ...day,
        status: 'anything',
      } as unknown as DashboardFilter),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('includes actual company-scoped hierarchy names for authorized task details', async () => {
    rows = [];
    await expect(
      service.detail(phone, company, task, day),
    ).rejects.toBeInstanceOf(NotFoundException);
    const sql = request()[0];
    expect(sql).toContain('visible."companyName"');
    expect(sql).toContain('visible."departmentName"');
    expect(sql).toContain('subcategory.name AS "subcategoryName"');
    expect(sql).toContain(
      'subcategory.company_id = d.company_id AND subcategory.id = d.subcategory_id',
    );
  });
});
