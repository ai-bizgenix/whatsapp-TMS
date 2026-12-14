import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskService } from './task.service';
import * as taskReference from './task-reference';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

const actor: Actor = {
  id: '00000000-0000-4000-8000-000000000001',
  role: 'ADMIN',
  display_name: 'Task reference fixture',
  email: 'task-reference@example.test',
  auth_version: 1,
};
const scope: WorkScope = {
  companyId: '00000000-0000-4000-8000-000000000002',
  companyName: 'Fixture company',
  employeeId: null,
};
const taskId = '00000000-0000-4000-8000-000000000003';
const employeeId = '00000000-0000-4000-8000-000000000004';
const draft = {
  title: 'Reference test task',
  dueDate: '2026-11-29',
  assignedEmployeeIds: [employeeId],
};

function taskManager(
  collisionReferences: ReadonlySet<string> = new Set(),
  alwaysCollide = false,
) {
  const query = jest.fn(async (sql: string, parameters?: unknown[]) => {
    if (sql.includes('SELECT e.id FROM public.employees'))
      return [{ id: employeeId }];
    if (sql.includes('SELECT EXISTS (')) return [{ available: true }];
    if (sql.includes('INSERT INTO public.tasks')) {
      const referenceId = String(
        parameters?.[Math.max(0, (parameters?.length ?? 0) - 1)],
      );
      if (alwaysCollide || collisionReferences.has(referenceId)) return [];
      return [{ id: taskId, referenceId }];
    }
    return [];
  });
  return { manager: { query } as unknown as EntityManager, query };
}

describe('task reference IDs', () => {
  afterEach(() => jest.restoreAllMocks());

  it('generates TSK references with six uppercase alphanumeric characters', () => {
    for (let index = 0; index < 100; index++) {
      expect(taskReference.generateTaskReferenceId()).toMatch(
        /^TSK-[A-Z0-9]{6}$/,
      );
    }
  });

  it('returns a UUID and reference from the shared task creation path and retries collisions', async () => {
    const candidates = ['TSK-AAAAAA', 'TSK-AAAAAA', 'TSK-BBBBBB'];
    jest
      .spyOn(taskReference, 'generateTaskReferenceId')
      .mockImplementation(() => candidates.shift() ?? 'TSK-CCCCCC');
    const { manager, query } = taskManager(new Set(['TSK-AAAAAA']));
    const service = new TaskService(new CoreService());

    await expect(
      service.createInCompany(manager, actor, scope, draft),
    ).resolves.toEqual({ id: taskId, referenceId: 'TSK-BBBBBB' });

    const inserts = query.mock.calls.filter(([sql]) =>
      sql.includes('INSERT INTO public.tasks'),
    );
    expect(inserts).toHaveLength(3);
    expect(inserts[0][0]).toContain('ON CONFLICT (reference_id) DO NOTHING');
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('INSERT INTO public.task_assignment_history'),
      ),
    ).toBe(true);
  });

  it('fails cleanly after the bounded number of reference collisions', async () => {
    jest
      .spyOn(taskReference, 'generateTaskReferenceId')
      .mockReturnValue('TSK-AAAAAA');
    const { manager, query } = taskManager(new Set(), true);
    const service = new TaskService(new CoreService());

    await expect(
      service.createInCompany(manager, actor, scope, draft),
    ).rejects.toMatchObject({ status: 503 });
    expect(
      query.mock.calls.filter(([sql]) =>
        sql.includes('INSERT INTO public.tasks'),
      ),
    ).toHaveLength(taskReference.taskReferenceIdAttempts);
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('INSERT INTO public.task_assignments'),
      ),
    ).toBe(false);
  });
});
