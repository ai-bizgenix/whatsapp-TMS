import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

function uuid(value: number) {
  return `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
}

const companyId = uuid(1);
const departmentId = uuid(2);
const taskId = uuid(3);
const supervisorEmployeeId = uuid(4);
const assignmentId = uuid(5);
const otherId = uuid(6);
const candidate = { employeeId: uuid(7), name: 'Candidate employee' };
const actor: Actor = {
  id: uuid(8),
  role: 'SUPERVISOR',
  display_name: 'Supervisor',
  email: 'supervisor@example.test',
  auth_version: 1,
};
const scope: WorkScope = {
  companyId,
  companyName: 'Fixture company',
  employeeId: supervisorEmployeeId,
  supervisorDepartmentIds: [departmentId],
};
const task = { id: taskId, status: 'IN_PROGRESS', department_id: departmentId };
const source = { id: assignmentId };

function fixture() {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>();
  const manager = { query } as unknown as EntityManager;
  const core = new CoreService();
  jest.spyOn(core, 'actor').mockResolvedValue(actor);
  jest
    .spyOn(core, 'scoped')
    .mockImplementation(async (_actor, _company, _owner, operation) =>
      operation(manager, scope),
    );
  return { query, manager, tasks: new TaskService(core) };
}

describe('shared forwarding candidate rules', () => {
  it('keeps the Web response, page size, and name search', async () => {
    const { query, tasks } = fixture();
    const results = Array.from({ length: 21 }, (_, index) => ({
      employeeId: uuid(index + 10),
      name: `Candidate ${index}`,
    }));
    query
      .mockResolvedValueOnce([task])
      .mockResolvedValueOnce([source])
      .mockResolvedValueOnce(results);

    await expect(
      tasks.forwardCandidates('test', companyId, taskId, '  Candidate  ', '2'),
    ).resolves.toEqual({ items: results.slice(0, 20), hasMore: true });
    expect(query.mock.calls[2][1]).toEqual([
      companyId,
      departmentId,
      'Candidate',
      taskId,
      21,
      20,
    ]);
  });

  it('uses active company and department membership for both list and selected employee checks', async () => {
    const { query, manager, tasks } = fixture();
    query
      .mockResolvedValueOnce([task])
      .mockResolvedValueOnce([source])
      .mockResolvedValueOnce([candidate]);

    await expect(
      tasks.forwardCandidatesInCompany(manager, actor, scope, taskId, {
        limit: 1,
        offset: 0,
        expectedAssignmentId: assignmentId,
        expectedDepartmentId: departmentId,
        employeeId: candidate.employeeId,
      }),
    ).resolves.toEqual({ items: [candidate], hasMore: false, departmentId });
    expect(query.mock.calls[0]).toEqual([
      expect.stringContaining('FOR SHARE'),
      [companyId, taskId],
    ]);
    expect(query.mock.calls[1][1]).toEqual([
      companyId,
      taskId,
      supervisorEmployeeId,
      actor.id,
      actor.auth_version,
      assignmentId,
      null,
    ]);
    const [sql, values] = query.mock.calls[2];
    for (const predicate of [
      "m.role = 'EMPLOYEE' AND m.is_active",
      'u.role = m.role AND u.is_active',
      'e.company_id = $1 AND e.is_active',
      'company_roster.company_id = e.company_id',
      'company_roster.department_id = $2',
      'a.task_id = $4 AND a.employee_id = e.id AND a.unassigned_at IS NULL',
      'AND e.id = $7',
    ]) {
      expect(sql).toContain(predicate);
    }
    expect(values).toEqual([
      companyId,
      departmentId,
      '',
      taskId,
      2,
      0,
      candidate.employeeId,
    ]);
  });

  it.each([
    ['inactive assignment', task, [], scope, assignmentId, departmentId, 404],
    [
      'unmanaged department',
      task,
      [source],
      { ...scope, supervisorDepartmentIds: [otherId] },
      assignmentId,
      departmentId,
      404,
    ],
    [
      'missing department',
      { ...task, department_id: null },
      [source],
      scope,
      assignmentId,
      departmentId,
      409,
    ],
    [
      'completed task',
      { ...task, status: 'COMPLETED' },
      [source],
      scope,
      assignmentId,
      departmentId,
      409,
    ],
    ['recreated assignment', task, [source], scope, otherId, departmentId, 404],
    ['changed department', task, [source], scope, assignmentId, otherId, 404],
  ])(
    'rejects %s before fetching employees',
    async (
      _reason,
      task,
      sources,
      scope,
      expectedAssignmentId,
      expectedDepartmentId,
      status,
    ) => {
      const { query, manager, tasks } = fixture();
      query.mockResolvedValueOnce([task]).mockResolvedValueOnce(sources);

      await expect(
        tasks.forwardCandidatesInCompany(manager, actor, scope, taskId, {
          limit: 8,
          offset: 0,
          expectedAssignmentId,
          expectedDepartmentId,
        }),
      ).rejects.toMatchObject({ status });
      expect(query).toHaveBeenCalledTimes(2);
    },
  );
});
