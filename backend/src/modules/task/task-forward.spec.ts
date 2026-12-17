import type { EntityManager } from 'typeorm';
import { type Actor, CoreService, type WorkScope } from '../core/core.service';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const companyId = '00000000-0000-4000-8000-000000000001';
const departmentId = '00000000-0000-4000-8000-000000000002';
const taskId = '00000000-0000-4000-8000-000000000003';
const sourceAssignmentId = '00000000-0000-4000-8000-000000000004';
const employeeAssignmentId = '00000000-0000-4000-8000-000000000005';
const supervisorEmployeeId = '00000000-0000-4000-8000-000000000006';
const selectedEmployeeId = '00000000-0000-4000-8000-000000000007';
const temporaryEmployeeId = '00000000-0000-4000-8000-000000000009';
const temporaryAssignmentId = '00000000-0000-4000-8000-000000000010';
const actor: Actor = {
  id: '00000000-0000-4000-8000-000000000008',
  role: 'SUPERVISOR',
  display_name: 'Forwarding Supervisor',
  email: 'supervisor@example.test',
  auth_version: 1,
};
const scope: WorkScope = {
  companyId,
  employeeId: supervisorEmployeeId,
  companyName: 'Fixture company',
  supervisorDepartmentIds: [departmentId],
};
const context = {
  expectedAssignmentId: sourceAssignmentId,
  expectedDepartmentId: departmentId,
};
const taskResult = {
  id: taskId,
  status: 'IN_PROGRESS',
  assignedEmployeeIds: [selectedEmployeeId],
};

function fixture({
  eligible = true,
  alreadyAssigned = false,
  retired = false,
  includesTemporary = false,
} = {}) {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
    async (sql, parameters) => {
      if (sql.startsWith('SELECT id, status, department_id FROM public.tasks'))
        return [
          { id: taskId, status: 'IN_PROGRESS', department_id: departmentId },
        ];
      if (sql.startsWith('SELECT a.id, a.unassigned_at IS NOT NULL AS retired'))
        return parameters?.[5] && parameters[5] !== sourceAssignmentId
          ? []
          : [{ id: sourceAssignmentId, retired }];
      if (sql.startsWith('SELECT e.id FROM public.employees'))
        return eligible ? [{ id: selectedEmployeeId }] : [];
      if (
        sql.startsWith('SELECT id, employee_id') &&
        sql.includes('FROM public.task_assignments')
      )
        return [
          { id: sourceAssignmentId, employee_id: supervisorEmployeeId },
          ...(alreadyAssigned
            ? [{ id: employeeAssignmentId, employee_id: selectedEmployeeId }]
            : []),
          ...(includesTemporary
            ? [
                {
                  id: temporaryAssignmentId,
                  employee_id: null,
                  temporary_employee_id: temporaryEmployeeId,
                },
              ]
            : []),
        ];
      if (sql.startsWith('SELECT pg_advisory_xact_lock')) return [];
      if (sql.startsWith('INSERT INTO public.task_assignments'))
        return [{ id: employeeAssignmentId }];
      if (sql.includes("to_regclass('public.task_assignment_notifications')"))
        return [{ available: true }];
      if (sql.startsWith('INSERT INTO public.task_assignment_notifications'))
        return [];
      if (sql.startsWith('INSERT INTO public.task_assignment_history'))
        return [];
      if (
        sql.startsWith('UPDATE public.task_assignments') ||
        sql.startsWith('WITH state AS')
      )
        return [];
      if (sql.includes('FROM pg_catalog.pg_attribute'))
        return [{ temporaryAvailable: includesTemporary }];
      if (sql.includes('ORDER BY t.created_at DESC, t.id')) return [taskResult];
      throw new Error(`Unexpected task query: ${sql.split('\n')[0]}`);
    },
  );
  const manager = { query } as unknown as EntityManager;
  const core = new CoreService();
  jest.spyOn(core, 'actor').mockResolvedValue(actor);
  jest
    .spyOn(core, 'scoped')
    .mockImplementation(async (_actor, _company, _owner, operation) =>
      operation(manager, scope),
    );
  return { manager, query, tasks: new TaskService(core) };
}

describe('shared forwarding write', () => {
  it('hands off on the same task, retires only the source assignment, records provenance, and rolls up the task', async () => {
    const { tasks, manager, query } = fixture();

    await expect(
      tasks.forwardInCompany(
        manager,
        actor,
        scope,
        taskId,
        selectedEmployeeId,
        context,
      ),
    ).resolves.toEqual({
      task: taskResult,
      added: true,
      assignmentId: employeeAssignmentId,
    });

    expect(query.mock.calls[0]).toEqual([
      expect.stringContaining('FOR UPDATE'),
      [companyId, taskId],
    ]);
    expect(query.mock.calls[1][1]).toEqual([
      companyId,
      taskId,
      supervisorEmployeeId,
      actor.id,
      actor.auth_version,
      sourceAssignmentId,
      selectedEmployeeId,
    ]);
    expect(query.mock.calls[2]).toEqual([
      expect.stringContaining("m.role = 'EMPLOYEE' AND m.is_active"),
      [companyId, departmentId, selectedEmployeeId],
    ]);
    expect(query.mock.calls[2][0]).toContain(
      'company_roster.department_id = $2',
    );
    expect(query.mock.calls[2][0]).toContain('u.role = m.role AND u.is_active');
    const insert = query.mock.calls.findIndex(([sql]) =>
      sql.startsWith('INSERT INTO public.task_assignments'),
    );
    expect(query.mock.calls[insert - 1]).toEqual([
      expect.stringContaining("'employee-daily-update:'"),
      [companyId, selectedEmployeeId],
    ]);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(
        'ON CONFLICT (company_id, task_id, employee_id) WHERE unassigned_at IS NULL DO NOTHING',
      ),
      [companyId, taskId, actor.id, [selectedEmployeeId]],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE public.task_assignments'),
      [companyId, taskId, sourceAssignmentId],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO public.task_assignment_history'),
      [
        companyId,
        taskId,
        actor.id,
        [supervisorEmployeeId],
        [selectedEmployeeId],
        departmentId,
        selectedEmployeeId,
        employeeAssignmentId,
        sourceAssignmentId,
      ],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('unassigned_at IS NULL'),
      [companyId, taskId, false],
    );
  });

  it('retains the temporary assignment when forwarding an internal assignment', async () => {
    const { tasks, manager, query } = fixture({ includesTemporary: true });

    await expect(
      tasks.forwardInCompany(
        manager,
        actor,
        scope,
        taskId,
        selectedEmployeeId,
        context,
      ),
    ).resolves.toMatchObject({
      added: true,
      assignmentId: employeeAssignmentId,
    });

    const updates = query.mock.calls.filter(([sql]) =>
      sql.startsWith('UPDATE public.task_assignments'),
    );
    expect(updates).toEqual([
      [expect.any(String), [companyId, taskId, sourceAssignmentId]],
    ]);
    const [, parameters] = query.mock.calls.find(([sql]) =>
      sql.startsWith('INSERT INTO public.task_assignment_history'),
    );
    expect(parameters).toEqual([
      companyId,
      taskId,
      actor.id,
      [supervisorEmployeeId],
      [selectedEmployeeId],
      departmentId,
      selectedEmployeeId,
      employeeAssignmentId,
      sourceAssignmentId,
      [temporaryEmployeeId],
      [temporaryEmployeeId],
    ]);
  });

  it('returns an exact retired-source replay without updating any assignment', async () => {
    const { tasks, query } = fixture({ retired: true });
    await expect(
      tasks.forward('web-session', companyId, taskId, {
        employeeId: selectedEmployeeId,
      }),
    ).resolves.toEqual({ task: taskResult, added: false });
    expect(query.mock.calls[1][0]).toContain('recipient.employee_id = $7');
    expect(query.mock.calls.some(([sql]) => /^(INSERT|UPDATE)/.test(sql))).toBe(
      false,
    );
  });

  it('notifies the new Web forwarding recipient and preserves the response', async () => {
    const { tasks, query } = fixture();
    await expect(
      tasks.forward('web-session', companyId, taskId, {
        employeeId: selectedEmployeeId,
      }),
    ).resolves.toEqual({
      task: taskResult,
      added: true,
    });
    const notices = query.mock.calls.filter(([sql]) =>
      sql.startsWith('INSERT INTO public.task_assignment_notifications'),
    );
    expect(notices).toHaveLength(1);
    expect(notices[0][1]).toEqual([
      companyId,
      [employeeAssignmentId],
      'FORWARDED',
      actor.display_name,
      actor.id,
    ]);
  });

  it('does not record a Web notification for an already-assigned recipient', async () => {
    const { tasks, query } = fixture({ alreadyAssigned: true });
    await expect(
      tasks.forward('web-session', companyId, taskId, {
        employeeId: selectedEmployeeId,
      }),
    ).resolves.toEqual({ task: taskResult, added: false });
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('task_assignment_notifications'),
      ),
    ).toBe(false);
  });

  it('returns added false for an active assignee without writing another assignment or history', async () => {
    const { tasks, manager, query } = fixture({ alreadyAssigned: true });
    await expect(
      tasks.forwardInCompany(
        manager,
        actor,
        scope,
        taskId,
        selectedEmployeeId,
        context,
      ),
    ).resolves.toMatchObject({
      task: taskResult,
      added: false,
      assignmentId: undefined,
    });
    expect(query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(
      false,
    );
  });

  it('revalidates the Employee before writing and rejects an ineligible recipient', async () => {
    const { tasks, manager, query } = fixture({ eligible: false });
    await expect(
      tasks.forwardInCompany(
        manager,
        actor,
        scope,
        taskId,
        selectedEmployeeId,
        context,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(query).toHaveBeenCalledTimes(3);
  });

  it.each([
    { ...context, expectedAssignmentId: employeeAssignmentId },
    { ...context, expectedDepartmentId: companyId },
  ])(
    'rejects changed task context before querying the recipient',
    async (changedContext) => {
      const { tasks, manager, query } = fixture();
      await expect(
        tasks.forwardInCompany(
          manager,
          actor,
          scope,
          taskId,
          selectedEmployeeId,
          changedContext,
        ),
      ).rejects.toMatchObject({ status: 404 });
      expect(query).toHaveBeenCalledTimes(2);
    },
  );
});
