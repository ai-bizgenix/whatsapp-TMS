import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskController } from './task.controller';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const companyId = '00000000-0000-4000-8000-000000000001';
const employeeId = '00000000-0000-4000-8000-000000000002';
const taskId = '00000000-0000-4000-8000-000000000003';
const departmentId = '00000000-0000-4000-8000-000000000004';
const temporaryEmployeeId = '00000000-0000-4000-8000-000000000006';
const shopId = '00000000-0000-4000-8000-000000000007';
const status = 'COMPLETED';

function fixture(
  role: Actor['role'],
  rows: unknown[] = [],
  temporaryAvailable = false,
  reschedulesAvailable = false,
) {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]]>(
    async (sql) => {
      if (sql.includes('FROM pg_catalog.pg_attribute'))
        return [
          {
            importanceAvailable: true,
            temporaryAvailable,
            reschedulesAvailable,
            reportingAvailable: reschedulesAvailable,
          },
        ];
      return rows;
    },
  );
  const manager = { query } as unknown as EntityManager;
  const core = new CoreService();
  const actor: Actor = {
    id: '00000000-0000-4000-8000-000000000005',
    role,
    display_name: 'Task tabs fixture',
    email: 'task-tabs@example.test',
    auth_version: 1,
  };
  const scope: WorkScope = {
    companyId,
    companyName: 'Fixture company',
    employeeId: role === 'ADMIN' ? null : employeeId,
    ...(role === 'SUPERVISOR' && { supervisorDepartmentIds: [departmentId] }),
  };
  const identifyActor = jest.spyOn(core, 'actor').mockResolvedValue(actor);
  jest
    .spyOn(core, 'scoped')
    .mockImplementation(async (_actor, _company, _ownerOnly, operation) =>
      operation(manager, scope),
    );
  const taskRead = () =>
    query.mock.calls.find(([sql]) => sql.includes('FROM public.tasks t'));
  return {
    controller: new TaskController(new TaskService(core)),
    identifyActor,
    taskRead,
  };
}

describe('Employee task tabs', () => {
  afterEach(() => jest.restoreAllMocks());

  it('applies separate owned and collector freeze predicates before pagination, preserving the detail roster', async () => {
    const list = fixture('EMPLOYEE', [{ __total: 0, __page: 1 }], true, true);
    await list.controller.list('auth', companyId, {
      employeeTab: 'active',
      page: '1',
      perPage: '10',
    });
    const sql = list.taskRead()[0];
    const beforeCount = sql.slice(0, sql.indexOf('counted AS'));
    expect(beforeCount).toContain('AS "ownAssignmentId"');
    expect(beforeCount).not.toContain("'assignmentId', x.id, 'dueDate'");
    expect(beforeCount).toContain('hold_request.assignment_id = x.id');
    expect(beforeCount).toContain('COALESCE(x.rescheduled_due_at, t.due_at)');
    expect(beforeCount).toMatch(
      /r\.collector_employee_id = \$2\s+AND NOT EXISTS/,
    );
    const detail = fixture('EMPLOYEE', [{ id: taskId }], true, true);
    await detail.controller.get('auth', companyId, taskId);
    expect(detail.taskRead()[0]).not.toMatch(
      /r\.collector_employee_id = \$2\s+AND NOT EXISTS/,
    );
  });

  it.each([
    {
      employeeTab: 'active',
      awaitingDailySubmission: true,
      predicate:
        /a\.status\s*<>\s*'COMPLETED'\s+OR\s+daily_tab\.awaiting_submission/,
    },
    {
      employeeTab: 'done',
      awaitingDailySubmission: false,
      predicate:
        /a\.status\s*=\s*'COMPLETED'\s+AND\s+NOT\s+daily_tab\.awaiting_submission/,
    },
  ])(
    'filters the $employeeTab tab before count and pagination',
    async ({ employeeTab, awaitingDailySubmission, predicate }) => {
      const row = { id: taskId, status, awaitingDailySubmission };
      const { controller, taskRead } = fixture('EMPLOYEE', [
        { ...row, __total: 24, __page: 2 },
      ]);

      await expect(
        controller.list('auth', companyId, {
          employeeTab,
          page: '2',
          perPage: '10',
        }),
      ).resolves.toEqual({
        items: [row],
        total: 24,
        page: 2,
        perPage: 10,
      });

      const [sql, parameters] = taskRead();
      const count = sql.indexOf('counted AS');
      expect(count).toBeGreaterThan(0);
      expect(sql.slice(0, count)).toMatch(predicate);
      expect(sql).toMatch(/SELECT count\(\*\)::int AS total FROM matched/);
      expect(sql).toMatch(/FROM matched ORDER BY[\s\S]*?LIMIT/);
      expect(parameters.slice(0, 2)).toEqual([companyId, employeeId]);
      expect(parameters.slice(-2)).toEqual([10, 2]);
    },
  );

  it('projects the same-day unsubmitted completion flag on detail without changing raw status', async () => {
    const row = { id: taskId, status, awaitingDailySubmission: true };
    const { controller, taskRead } = fixture('EMPLOYEE', [row]);
    await expect(controller.get('auth', companyId, taskId)).resolves.toEqual(
      row,
    );

    const [sql, parameters] = taskRead();
    expect(parameters.slice(0, 3)).toEqual([companyId, employeeId, taskId]);
    expect(sql).toMatch(/ELSE a\.status END\)::text AS status/);
    expect(sql).toMatch(
      /daily_tab\.awaiting_submission AS "awaitingDailySubmission"/,
    );
    expect(sql).toMatch(/x\.completed_at\b/);
    expect(sql).toMatch(
      /x\.unassigned_at IS NULL\s+AND \(\$2::uuid IS NULL OR x\.employee_id = \$2\)/,
    );
    expect(sql).toMatch(/a\.status\s*=\s*'COMPLETED'/);
    expect(sql).toMatch(
      /\(a\.completed_at AT TIME ZONE 'Asia\/Kolkata'\)::date\s*=\s*\(statement_timestamp\(\) AT TIME ZONE 'Asia\/Kolkata'\)::date/,
    );
    expect(sql).toMatch(
      /NOT EXISTS\s*\(\s*SELECT 1 FROM public\.employee_daily_task_submissions r\s+WHERE\s+r\.company_id = t\.company_id\s+AND\s+r\.employee_id = \$2\s+AND\s+r\.local_date\s*=/,
    );
  });

  it('retains the raw status filter when requesting an Employee tab', async () => {
    const { controller, taskRead } = fixture('EMPLOYEE');
    await controller.list('auth', companyId, {
      employeeTab: 'active',
      openOnly: 'true',
      status,
    });

    const [sql, parameters] = taskRead();
    expect(sql).toMatch(/\$8::text IS NULL OR[\s\S]*?::text = \$8/);
    expect(sql).toMatch(/NOT \$5::boolean OR[\s\S]*?<> 'COMPLETED'/);
    expect(sql).toMatch(
      /a\.status\s*<>\s*'COMPLETED'\s+OR\s+daily_tab\.awaiting_submission/,
    );
    expect(parameters[4]).toBe(true);
    expect(parameters[7]).toBe(status);
  });

  it.each(['ADMIN', 'SUPERVISOR'] as const)(
    'forbids %s from opting into Employee tabs',
    async (role) => {
      const { controller, identifyActor, taskRead } = fixture(role);
      await expect(
        controller.list('auth', companyId, { employeeTab: 'done' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(identifyActor).toHaveBeenCalledWith('auth');
      expect(taskRead()).toBeUndefined();
    },
  );

  it.each(['other', '', 'active,done'])(
    'rejects invalid Employee tab %j',
    async (employeeTab) => {
      const { controller, taskRead } = fixture('EMPLOYEE');
      await expect(
        controller.list('auth', companyId, { employeeTab }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(taskRead()).toBeUndefined();
    },
  );

  it('keeps Supervisor work and status filters without reading Employee receipts', async () => {
    const { controller, taskRead } = fixture('SUPERVISOR');
    await expect(
      controller.list('auth', companyId, { work: 'team', status }),
    ).resolves.toEqual([]);

    const [sql, parameters] = taskRead();
    expect(sql).toContain(
      'AND NOT (visibility.own_assignment OR visibility.forwarded_by_me)',
    );
    expect(sql).not.toContain('employee_daily_task_submissions');
    expect(parameters[7]).toBe(status);
    expect(parameters).toContainEqual([departmentId]);
  });
});

describe('Temporary employee task filter', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each(['ADMIN', 'SUPERVISOR'] as const)(
    'filters the visible temporary roster for %s before pagination',
    async (role) => {
      const { controller, taskRead } = fixture(
        role,
        [{ id: taskId, __total: 1, __page: 1 }],
        true,
      );
      await expect(
        controller.list('auth', companyId, {
          departmentId,
          shopId,
          temporaryEmployeeId,
          page: '1',
          perPage: '10',
        }),
      ).resolves.toEqual({
        items: [{ id: taskId }],
        total: 1,
        page: 1,
        perPage: 10,
      });

      const [sql, parameters] = taskRead();
      const predicate = `$${parameters.length - 2}::uuid = ANY(external.ids)`;
      expect(sql.slice(0, sql.indexOf('counted AS'))).toContain(predicate);
      expect(sql).toContain('x.unassigned_at IS NULL');
      expect(parameters.slice(-5)).toEqual([
        departmentId,
        shopId,
        temporaryEmployeeId,
        10,
        1,
      ]);
      if (role === 'SUPERVISOR') {
        expect(sql).toContain(
          'visibility.within_scope AND responsible.employee_id = $11',
        );
      }
    },
  );

  it('rejects temporary filtering for Employees', async () => {
    const { controller, taskRead } = fixture('EMPLOYEE', [], true);
    await expect(
      controller.list('auth', companyId, { temporaryEmployeeId }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(taskRead()).toBeUndefined();
  });

  it('validates the temporary employee ID', async () => {
    const { controller, taskRead } = fixture('ADMIN', [], true);
    await expect(
      controller.list('auth', companyId, { temporaryEmployeeId: 'invalid' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(taskRead()).toBeUndefined();
  });

  it('matches no tasks on a schema without temporary assignments', async () => {
    const { controller, taskRead } = fixture('ADMIN');
    await expect(
      controller.list('auth', companyId, { temporaryEmployeeId }),
    ).resolves.toEqual([]);
    const [sql, parameters] = taskRead();
    expect(sql).toMatch(/AND FALSE\s+ORDER BY/);
    expect(sql).not.toContain('external.ids');
    expect(parameters).not.toContain(temporaryEmployeeId);
  });
});
