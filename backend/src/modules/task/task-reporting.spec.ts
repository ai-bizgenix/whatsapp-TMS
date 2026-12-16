import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: () => {
    throw new Error('Unexpected database connection');
  },
}));

const uuid = (n: number) =>
  '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [
  company,
  task,
  department,
  supervisor,
  source,
  temporary,
  assignment,
  collector,
  replacement,
] = Array.from({ length: 9 }, (_, i) => uuid(i + 1));

function fixture(
  options: {
    eligible?: boolean;
    originalSupervisor?: boolean;
    submitted?: boolean;
    role?: Actor['role'];
    managedDepartment?: string;
    replay?: boolean;
  } = {},
) {
  let responsible: string | null = null;
  let revision = 1;
  const notices: unknown[][] = [];
  const actor: Actor = {
    id: supervisor,
    role: options.role ?? 'SUPERVISOR',
    email: '',
    display_name: 'Fixture',
    auth_version: 1,
  };
  const scope: WorkScope = {
    companyId: company,
    companyName: 'Fixture',
    employeeId: uuid(11),
    supervisorDepartmentIds: [options.managedDepartment ?? department],
  };
  const query = jest.fn(
    async (sql: string, args: unknown[] = []): Promise<unknown[]> => {
      if (sql.includes('FROM pg_catalog.pg_attribute'))
        return [
          {
            temporaryAvailable: true,
            reportingAvailable: true,
            hierarchyAvailable: true,
          },
        ];
      if (sql.startsWith('SELECT pg_advisory_xact_lock')) return [];
      if (sql.startsWith('SELECT id, status, department_id'))
        return [{ id: task, department_id: department, status: 'IN_PROGRESS' }];
      if (sql.startsWith('SELECT a.id, a.unassigned_at'))
        return [{ id: source, retired: options.replay ?? false }];
      if (
        sql.startsWith(
          'SELECT 1 FROM public.temporary_reporting_responsibilities r',
        )
      )
        return args[4] === responsible ? [{}] : [];
      if (sql.startsWith('SELECT e.id FROM public.employees'))
        return options.eligible === false ? [] : [{ id: collector }];
      if (sql.startsWith('SELECT e.id AS "employeeId"'))
        return [{ employeeId: collector, name: 'Collector' }];
      if (sql.startsWith('SELECT id FROM public.temporary_employees'))
        return [{ id: temporary }];
      if (sql.startsWith('SELECT id, employee_id'))
        return [{ id: source, employee_id: scope.employeeId }];
      if (sql.startsWith('INSERT INTO public.task_assignments'))
        return [{ id: assignment }];
      if (
        sql.startsWith(
          'INSERT INTO public.temporary_reporting_responsibilities',
        )
      ) {
        responsible = args[4] as string | null;
        return [];
      }
      if (sql.startsWith('SELECT r.collector_employee_id'))
        return options.originalSupervisor === false
          ? []
          : [
              {
                collectorEmployeeId: responsible,
                revision,
                submitted: Boolean(options.submitted),
              },
            ];
      if (
        sql.startsWith(
          'WITH changed AS (UPDATE public.temporary_reporting_responsibilities',
        )
      ) {
        responsible = args[3] as string | null;
        return [{ revision: ++revision }];
      }
      if (sql.startsWith('INSERT INTO public.task_reporting_notifications')) {
        notices.push(args);
        return [];
      }
      if (sql.includes('ORDER BY t.created_at')) return [{ id: task }];
      if (
        sql.startsWith('UPDATE public.task_assignments') ||
        sql.startsWith('INSERT INTO public.task_assignment_history') ||
        sql.startsWith('WITH state AS')
      )
        return [];
      throw new Error('Unexpected query: ' + sql.slice(0, 120));
    },
  );
  const core = new CoreService();
  jest.spyOn(core, 'actor').mockResolvedValue(actor);
  jest
    .spyOn(core, 'scoped')
    .mockImplementation(async (_actor, _company, _admin, run) =>
      run({ query } as unknown as EntityManager, scope),
    );
  const tasks = new TaskService(core);
  return {
    query,
    notices,
    tasks,
    forward: (fields: { collectorEmployeeId?: unknown }) =>
      tasks.forward('session', company, task, {
        temporaryEmployeeId: temporary,
        ...fields,
      }),
    change: (employeeId: string | null, observedRevision: number) =>
      tasks.changeReportCollector('session', company, task, assignment, {
        collectorEmployeeId: employeeId,
        revision: observedRevision,
      }),
  };
}

describe('temporary report collectors', () => {
  it('rejects an explicit Self retry when an employee has already received the handoff', async () => {
    const f = fixture({ replay: true });
    await f.change(collector, 1);
    await expect(
      f.forward({ collectorEmployeeId: null }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      f.forward({ collectorEmployeeId: collector }),
    ).resolves.toMatchObject({ added: false });
    await expect(f.forward({})).resolves.toMatchObject({ added: false });
    expect(f.notices).toHaveLength(1);
  });
  it.each([
    {},
    { collectorEmployeeId: null },
    { collectorEmployeeId: collector },
  ])(
    'forwards with collector selection %j and preserves the source Admin',
    async (fields) => {
      const f = fixture();
      await expect(f.forward(fields)).resolves.toMatchObject({ added: true });
      const value =
        'collectorEmployeeId' in fields ? fields.collectorEmployeeId : null;
      expect(f.query).toHaveBeenCalledWith(
        expect.stringContaining(
          'SELECT company_id, task_id, $3, $4, assigned_by_user_id',
        ),
        [company, task, assignment, supervisor, value, source],
      );
      expect(f.notices).toEqual(
        value ? [[company, task, assignment, 1, null, collector]] : [],
      );
      expect(
        f.query.mock.calls.filter(([sql]) =>
          sql.startsWith('INSERT INTO public.task_assignments'),
        ),
      ).toHaveLength(1);
    },
  );

  it('checks active company membership and task department before creating any assignment', async () => {
    const f = fixture({ eligible: false });
    await expect(
      f.forward({ collectorEmployeeId: collector }),
    ).rejects.toMatchObject({ status: 400 });
    expect(f.query).toHaveBeenCalledWith(
      expect.stringContaining('company_roster.department_id = $2'),
      [company, department, collector],
    );
    expect(f.query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(
      false,
    );
  });

  it('changes only the exact reporting responsibility, suppresses replay and rejects stale changes', async () => {
    const f = fixture();
    await expect(f.change(collector, 1)).resolves.toEqual({
      collectorEmployeeId: collector,
      revision: 2,
      submitted: false,
    });
    await f.change(collector, 1);
    await expect(f.change(replacement, 1)).rejects.toMatchObject({
      status: 409,
    });
    await f.change(replacement, 2);
    await f.change(null, 3);
    expect(f.notices).toEqual([
      [company, task, assignment, 2, null, collector],
      [company, task, assignment, 3, collector, replacement],
      [company, task, assignment, 4, replacement, null],
    ]);
    expect(
      f.query.mock.calls.some(([sql]) =>
        sql.startsWith('UPDATE public.task_assignments'),
      ),
    ).toBe(false);
    const statements = f.query.mock.calls.slice(1, 4).map(([sql]) => sql);
    expect(statements).toEqual([
      expect.stringContaining('pg_advisory_xact_lock'),
      expect.stringContaining('FOR UPDATE'),
      expect.stringContaining('SELECT r.collector_employee_id'),
    ]);
  });

  it.each([
    { submitted: true, status: 409 },
    { originalSupervisor: false, status: 404 },
    { managedDepartment: uuid(55), status: 404 },
    { role: 'EMPLOYEE' as const, status: 403 },
  ])('rejects reassignment under %j', async ({ status, ...options }) => {
    const f = fixture(options);
    await expect(f.change(collector, 1)).rejects.toMatchObject({ status });
    expect(f.notices).toHaveLength(0);
  });

  it('lists active permanent employees for a handoff, including existing co-assignees', async () => {
    const f = fixture();
    await expect(
      f.tasks.reportCollectors('session', company, task, {
        assignmentId: assignment,
      }),
    ).resolves.toEqual({
      items: [{ employeeId: collector, name: 'Collector' }],
      hasMore: false,
    });
    const [sql, args] = f.query.mock.calls[f.query.mock.calls.length - 1];
    expect(sql).toContain("m.role = 'EMPLOYEE' AND m.is_active");
    expect(sql).not.toContain('public.task_assignments');
    expect(args.slice(0, 2)).toEqual([company, department]);
  });
});
