import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskController } from './task.controller';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const actor: Actor = {
  id: '00000000-0000-4000-8000-000000000001',
  role: 'ADMIN',
  display_name: 'Deadline fixture',
  email: 'fixture@example.test',
  auth_version: 1,
};
const scope: WorkScope = {
  companyId: '00000000-0000-4000-8000-000000000002',
  companyName: 'Fixture company',
  employeeId: null,
};
const taskId = '00000000-0000-4000-8000-000000000003';
const employeeId = '00000000-0000-4000-8000-000000000004';
const draft = { title: 'Check stock', assignedEmployeeIds: [employeeId] };

function fixture(existingDeadline: string | null = null) {
  let savedDeadline = existingDeadline;
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
    async (sql, parameters) => {
      if (sql.includes('SELECT e.id FROM public.employees'))
        return [{ id: employeeId }];
      if (sql.includes('FROM pg_catalog.pg_attribute'))
        return [{ available: true }];
      if (sql.includes('SELECT id, status, department_id FROM public.tasks'))
        return [{ id: taskId, status: 'IN_PROGRESS', department_id: null }];
      if (sql.includes('INSERT INTO public.tasks')) {
        savedDeadline = parameters[6] as string | null;
        return [{ id: taskId, referenceId: 'TSK-ABC123' }];
      }
      if (sql.includes('due_at = CASE WHEN true'))
        savedDeadline = parameters[4] as string | null;
      if (sql.includes('ORDER BY t.created_at DESC, t.id'))
        return [{ id: taskId, dueDate: savedDeadline }];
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
  return { controller, query };
}

describe('Task deadlines', () => {
  it.each([
    { dueDate: undefined, expected: null },
    { dueDate: null, expected: null },
    { dueDate: '2026-12-06', expected: '2026-12-06T18:29:59.000Z' },
    {
      dueDate: '2026-12-06T10:30:00+05:30',
      expected: '2026-12-06T05:00:00.000Z',
    },
  ])(
    'binds and returns $expected for creation',
    async ({ dueDate, expected }) => {
      const { controller, query } = fixture();
      await expect(
        controller.create('auth', scope.companyId, { ...draft, dueDate }),
      ).resolves.toEqual({ id: taskId, dueDate: expected });
      const write = query.mock.calls.find(([sql]) =>
        sql.includes('INSERT INTO public.tasks'),
      );
      expect(write?.[1]?.[6]).toBe(expected);
    },
  );

  it.each([
    { before: null, input: undefined, updateDate: false, expected: null },
    {
      before: '2026-12-06T05:00:00.000Z',
      input: undefined,
      updateDate: false,
      expected: '2026-12-06T05:00:00.000Z',
    },
    {
      before: '2026-12-06T05:00:00.000Z',
      input: null,
      updateDate: true,
      expected: null,
    },
    {
      before: null,
      input: '2026-12-06T10:30:00+05:30',
      updateDate: true,
      expected: '2026-12-06T05:00:00.000Z',
    },
  ])(
    'updates and reads a task with a $expected deadline',
    async ({ before, input, updateDate, expected }) => {
      const { controller, query } = fixture(before);
      await expect(
        controller.update('auth', scope.companyId, taskId, {
          ...draft,
          dueDate: input,
        }),
      ).resolves.toEqual({ id: taskId, dueDate: expected });
      const write = query.mock.calls.find(([sql]) =>
        sql.includes('UPDATE public.tasks SET title'),
      );
      expect(write?.[0]).toContain(
        `due_at = CASE WHEN ${updateDate} THEN $5::timestamptz ELSE due_at END`,
      );
      expect(write?.[1]?.[4]).toBe(updateDate ? expected : null);
      await expect(
        controller.get('auth', scope.companyId, taskId),
      ).resolves.toEqual({
        id: taskId,
        dueDate: expected,
      });
    },
  );

  it.each(['', '2026-02-30', '2026-12-06T00:00:00', {}])(
    'rejects a malformed due date %j',
    async (dueDate) => {
      const { controller, query } = fixture();
      await expect(
        controller.create('auth', scope.companyId, { ...draft, dueDate }),
      ).rejects.toThrow(/due date/);
      expect(query).not.toHaveBeenCalled();
    },
  );
});
