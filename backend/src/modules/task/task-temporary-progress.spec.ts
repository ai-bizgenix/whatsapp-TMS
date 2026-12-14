import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskController } from './task.controller';
import { taskHistoryPage } from './task-history';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const uuid = (index: number) =>
  `feed0000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const supervisor: Actor = {
  id: uuid(1),
  role: 'SUPERVISOR',
  display_name: 'Lead',
  email: 'lead@example.test',
  auth_version: 1,
};
const [
  companyId,
  departmentId,
  ownerId,
  taskId,
  temporaryEmployeeId,
  assignmentId,
  requestKey,
] = [2, 3, 4, 5, 6, 7, 8].map(uuid);
const recordedAt = '2026-12-11T05:00:00.000Z';
const scope: WorkScope = {
  companyId,
  companyName: 'Fixture',
  employeeId: ownerId,
  supervisorDepartmentIds: [departmentId],
};

function fixture({
  actor = supervisor,
  owned = true,
  placement = departmentId,
  status = 'IN_PROGRESS',
  replay,
}: {
  actor?: Actor;
  owned?: boolean;
  placement?: string;
  status?: string;
  replay?: boolean;
} = {}) {
  const result = { id: taskId };
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
    async (sql) => {
      if (sql.includes('FROM pg_catalog.pg_attribute'))
        return [{ temporaryAvailable: true }];
      if (sql.startsWith('SELECT id, status, department_id FROM public.tasks'))
        return [{ id: taskId, department_id: placement }];
      if (sql.startsWith('SELECT a.status, a.temporary_employee_id'))
        return owned
          ? [
              {
                status,
                temporary_employee_id: temporaryEmployeeId,
                recorded_at: recordedAt,
              },
            ]
          : [];
      if (sql.startsWith('SELECT kind::text'))
        return replay === undefined ? [] : [{ matches: replay }];
      if (sql.startsWith('SELECT drive_file_id, submission_sha256')) return [];
      if (sql.startsWith('WITH changed AS')) return [{ id: assignmentId }];
      if (
        sql.startsWith('INSERT INTO public.task_progress_updates') ||
        sql.startsWith('WITH state AS')
      )
        return [];
      if (sql.includes('ORDER BY t.created_at')) return [result];
      throw new Error(`Unexpected query: ${sql}`);
    },
  );
  const core = new CoreService();
  jest.spyOn(core, 'actor').mockResolvedValue(actor);
  const scoped = jest
    .spyOn(core, 'scoped')
    .mockImplementation(async (_actor, _company, _admin, run) =>
      run({ query } as unknown as EntityManager, scope),
    );
  const controller = new TaskController(new TaskService(core));
  const submit = (body: Parameters<TaskController['temporaryProgress']>[4]) =>
    controller.temporaryProgress(
      'session',
      companyId,
      taskId,
      assignmentId,
      body,
    );
  return { query, result, scoped, submit };
}

describe('temporary assignment progress', () => {
  it('writes an evidence row under the authenticated Supervisor and rolls up existing task status', async () => {
    const { query, result, submit } = fixture();
    await expect(
      submit({
        action: 'COMPLETED',
        note: '  Confirmed by consultant.  ',
        requestKey,
      }),
    ).resolves.toEqual(result);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE OF a'),
      [companyId, taskId, assignmentId, supervisor.id],
    );
    const authorizationSql = query.mock.calls.find(([sql]) =>
      sql.includes('FOR UPDATE OF a'),
    )[0];
    expect(authorizationSql).toContain(
      "a.assignment_type = 'TEMPORARY' AND a.unassigned_at IS NULL",
    );
    expect(authorizationSql).toContain(
      'HAVING count(DISTINCT candidate.user_id) = 1',
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('FROM public.temporary_employees e'),
      [
        companyId,
        assignmentId,
        'COMPLETED',
        supervisor.id,
        'Confirmed by consultant.',
        null,
        temporaryEmployeeId,
        departmentId,
        null,
        requestKey,
        null,
        null,
        null,
        null,
        null,
        recordedAt,
      ],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE public.task_assignments'),
      [companyId, assignmentId, 'COMPLETED', recordedAt, 'IN_PROGRESS'],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE public.tasks'),
      [companyId, taskId, false],
    );
    expect(
      query.mock.calls.every(([sql]) => !/whatsapp|daily_submission/.test(sql)),
    ).toBe(true);
  });

  it.each(['ADMIN', 'EMPLOYEE'] as const)(
    'rejects %s before opening the scoped transaction',
    async (role) => {
      const { query, scoped, submit } = fixture({
        actor: { ...supervisor, role },
      });
      await expect(
        submit({ action: 'PROGRESS', note: 'Update' }),
      ).rejects.toMatchObject({ status: 403 });
      expect(scoped).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    },
  );

  it.each([{ owned: false }, { placement: uuid(20) }])(
    'rejects out-of-scope progress for %j',
    async (options) => {
      const { query, submit } = fixture(options);
      await expect(
        submit({ action: 'PROGRESS', note: 'Update' }),
      ).rejects.toMatchObject({ status: 404 });
      expect(query.mock.calls.every(([sql]) => !sql.startsWith('INSERT'))).toBe(
        true,
      );
    },
  );

  it.each(['PROGRESS', 'COMPLETED', 'INCOMPLETE'] as const)(
    'requires a temporary progress note for %s',
    async (action) => {
      const { scoped, submit } = fixture();
      await expect(
        submit({
          action,
          note: '   ',
          ...(action === 'INCOMPLETE'
            ? { incompleteReason: 'Pending review' }
            : {}),
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(scoped).not.toHaveBeenCalled();
    },
  );

  it('never reopens a completed temporary assignment, and replays completion only when the recorded details match', async () => {
    const done = { action: 'COMPLETED', note: 'Done' };
    const { result, submit, query } = fixture({
      status: 'COMPLETED',
      replay: true,
    });
    await expect(submit(done)).resolves.toEqual(result);
    await expect(
      submit({ action: 'PROGRESS', note: 'Reopen' }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      fixture({ status: 'COMPLETED', replay: false }).submit(done),
    ).rejects.toMatchObject({ status: 409 });
    expect(query.mock.calls.every(([sql]) => !sql.startsWith('INSERT'))).toBe(
      true,
    );
  });

  it('reads temporary history using owner and department authorization with derived status transitions', async () => {
    const query = jest.fn().mockResolvedValue([{ items: [] }]);
    await taskHistoryPage(
      { query } as unknown as EntityManager,
      scope,
      taskId,
      'progress',
      {},
      true,
    );
    const [[sql, parameters]] = query.mock.calls;
    expect(sql).toContain('owner.employee_id = $3');
    expect(sql).toContain('p.department_id = ANY($4::uuid[])');
    expect(sql).toContain('p.recorded_by_user_id END AS "actorId"');
    expect(sql).toContain('THEN \'IN_PROGRESS\' END AS "previousStatus"');
    expect(sql).toContain(
      "CASE WHEN p.kind = 'COMPLETED' THEN 'COMPLETED' ELSE 'IN_PROGRESS' END",
    );
    expect(parameters).toEqual([
      companyId,
      taskId,
      ownerId,
      [departmentId],
      25,
      1,
    ]);
  });
});
