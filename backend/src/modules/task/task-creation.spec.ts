import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskController } from './task.controller';
import type { TaskRecurrenceService } from './task-recurrence.service';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const actor: Actor = {
  id: '00000000-0000-4000-8000-000000000001',
  role: 'ADMIN',
  display_name: 'Task creation fixture',
  email: 'task-creation@example.test',
  auth_version: 1,
};
const scope: WorkScope = {
  companyId: '00000000-0000-4000-8000-000000000002',
  companyName: 'Fixture company',
  employeeId: null,
};
const taskId = '00000000-0000-4000-8000-000000000003';
const employeeId = '00000000-0000-4000-8000-000000000004';
const assignmentId = '00000000-0000-4000-8000-000000000005';

describe('Web task creation', () => {
  it.each(['ADMIN', 'SUPERVISOR'] as const)(
    'records the %s assignment notice in the task transaction',
    async (role) => {
      const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
        async (sql) => {
          if (sql.includes('SELECT e.id FROM public.employees'))
            return [{ id: employeeId }];
          if (sql.includes('INSERT INTO public.tasks'))
            return [{ id: taskId, referenceId: 'TSK-ABC123' }];
          if (sql.includes('INSERT INTO public.task_assignments'))
            return [{ id: assignmentId }];
          if (
            sql.includes("to_regclass('public.task_assignment_notifications')")
          )
            return [{ available: true }];
          if (sql.includes('ORDER BY t.created_at DESC, t.id'))
            return [{ id: taskId }];
          return [];
        },
      );
      const manager = { query } as unknown as EntityManager;
      const core = new CoreService();
      jest.spyOn(core, 'actor').mockResolvedValue({ ...actor, role });
      jest
        .spyOn(core, 'scoped')
        .mockImplementation(async (_actor, _company, _ownerOnly, operation) =>
          operation(manager, scope),
        );
      await expect(
        new TaskService(core).create('mock', scope.companyId, {
          title: 'Check stock',
          assignedEmployeeIds: [employeeId],
        }),
      ).resolves.toEqual({ id: taskId });
      const insertIndex = query.mock.calls.findIndex(([sql]) =>
        sql.includes('INSERT INTO public.task_assignments'),
      );
      const noticeIndex = query.mock.calls.findIndex(([sql]) =>
        sql.includes('INSERT INTO public.task_assignment_notifications'),
      );
      expect(insertIndex).toBeGreaterThanOrEqual(0);
      expect(noticeIndex).toBeGreaterThan(insertIndex);
      expect(query.mock.calls[noticeIndex][1]).toEqual([
        scope.companyId,
        [assignmentId],
        'ASSIGNED',
        actor.display_name,
        actor.id,
      ]);
    },
  );

  it('preserves the one-time route and sends Repeat through schedule creation', async () => {
    const createTask = jest.fn().mockResolvedValue({ id: taskId });
    const createSchedule = jest.fn().mockResolvedValue({ id: 'schedule' });
    const controller = new TaskController(
      { create: createTask } as unknown as TaskService,
      { create: createSchedule } as unknown as TaskRecurrenceService,
    );
    const draft = { title: 'Check stock', assignedEmployeeIds: [employeeId] };
    const repeating = { ...draft, repeat: { frequency: 'DAILY' } };

    await expect(
      controller.create('mock', scope.companyId, draft),
    ).resolves.toEqual({
      id: taskId,
    });
    await expect(
      controller.create('mock', scope.companyId, repeating),
    ).resolves.toEqual({
      id: 'schedule',
    });
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(createTask).toHaveBeenCalledWith('mock', scope.companyId, draft);
    expect(createSchedule).toHaveBeenCalledTimes(1);
    expect(createSchedule).toHaveBeenCalledWith(
      'mock',
      scope.companyId,
      repeating,
    );
  });

  it('rejects a recurrence nested in a one-time batch before writing tasks', async () => {
    const query = jest.fn();
    const manager = { query } as unknown as EntityManager;
    const core = new CoreService();
    jest.spyOn(core, 'actor').mockResolvedValue(actor);
    jest
      .spyOn(core, 'scoped')
      .mockImplementation(async (_actor, _companyId, _ownerOnly, operation) =>
        operation(manager, scope),
      );
    const controller = new TaskController(new TaskService(core));

    await expect(
      controller.create('mock', scope.companyId, {
        items: [
          { title: 'Check stock', assignedEmployeeIds: [employeeId] },
          { title: 'Repeat stock check', repeat: { frequency: 'DAILY' } },
        ],
      }),
    ).rejects.toThrow('Create one repeat schedule at a time.');
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'omitted', input: {}, expected: '' },
    { name: 'blank', input: { description: '   ' }, expected: '' },
    {
      name: 'populated',
      input: { description: '  Check the labels.  ' },
      expected: 'Check the labels.',
    },
  ])('handles a description that is $name', async ({ input, expected }) => {
    const savedTask = { id: taskId, description: expected };
    const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
      async (sql) => {
        if (sql.includes('SELECT e.id FROM public.employees'))
          return [{ id: employeeId }];
        if (sql.includes('FROM pg_catalog.pg_attribute'))
          return [{ available: true }];
        if (sql.includes('INSERT INTO public.tasks'))
          return [{ id: taskId, referenceId: 'TSK-ABC123' }];
        if (sql.includes('ORDER BY t.created_at DESC, t.id'))
          return [savedTask];
        return [];
      },
    );
    const manager = { query } as unknown as EntityManager;
    const core = new CoreService();
    jest.spyOn(core, 'actor').mockResolvedValue(actor);
    jest
      .spyOn(core, 'scoped')
      .mockImplementation(async (_actor, _companyId, _ownerOnly, operation) =>
        operation(manager, scope),
      );
    const controller = new TaskController(new TaskService(core));
    const title = 'Check stock';

    await expect(
      controller.create('mock', scope.companyId, {
        title,
        dueDate: '2026-11-29',
        assignedEmployeeIds: [employeeId],
        ...input,
      }),
    ).resolves.toEqual(savedTask);

    const insert = query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO public.tasks'),
    );
    expect(insert?.[1]?.slice(0, 6)).toEqual([
      scope.companyId,
      actor.id,
      'WEB',
      null,
      title,
      expected,
    ]);
  });
});
