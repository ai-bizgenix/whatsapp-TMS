import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskController } from './task.controller';
import { TaskService } from './task.service';
import * as taskReference from './task-reference';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const actor: Actor = {
  id: '00000000-0000-4000-8000-000000000001',
  role: 'ADMIN',
  display_name: 'Task importance fixture',
  email: 'importance@example.test',
  auth_version: 1,
};
const scope: WorkScope = {
  companyId: '00000000-0000-4000-8000-000000000002',
  companyName: 'Fixture company',
  employeeId: null,
};
const employeeId = '00000000-0000-4000-8000-000000000003';
const departmentId = '00000000-0000-4000-8000-000000000004';
const shopId = '00000000-0000-4000-8000-000000000005';
const taskIds = [
  '00000000-0000-4000-8000-000000000006',
  '00000000-0000-4000-8000-000000000007',
  '00000000-0000-4000-8000-000000000008',
];
const [taskId] = taskIds;
const draft = {
  title: 'Check stock',
  assignedEmployeeIds: [employeeId],
  departmentId,
  shopId,
};

function fixture({ before = false, importanceAvailable = true } = {}) {
  const task = {
    id: taskId,
    isImportant: before,
  };
  let createCount = 0;
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
    async (sql, parameters = []) => {
      if (sql.includes('FROM pg_catalog.pg_attribute'))
        return [{ importanceAvailable }];
      if (sql.includes('SELECT id, status, department_id FROM public.tasks'))
        return [
          { id: taskId, status: 'IN_PROGRESS', department_id: departmentId },
        ];
      if (sql.includes('SELECT d.id FROM public.departments d'))
        return [{ id: departmentId }];
      if (sql.includes('AS valid_shop'))
        return [
          { valid_shop: parameters[1] === shopId, department_shop: shopId },
        ];
      if (sql.includes('SELECT e.id, e.name, e.is_active AS active'))
        return [{ id: employeeId }];
      if (sql.includes('SELECT id, employee_id FROM public.task_assignments'))
        return [{ id: taskId, employee_id: employeeId }];
      if (sql.includes('INSERT INTO public.tasks')) {
        task.isImportant = sql.includes(', is_important,')
          ? (parameters.at(-1) as boolean)
          : false;
        return [{ id: taskIds[createCount++], referenceId: 'TSK-ABC123' }];
      }
      if (sql.includes('UPDATE public.tasks SET title')) {
        const importantParameter = /is_important = \$(\d+)/.exec(sql);
        if (importantParameter)
          task.isImportant = parameters[
            Number(importantParameter[1]) - 1
          ] as boolean;
      }
      if (sql.includes('ORDER BY t.created_at DESC, t.id')) return [task];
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
  const inserts = () =>
    query.mock.calls.filter(([sql]) =>
      sql.includes('INSERT INTO public.tasks'),
    );
  const edits = () =>
    query.mock.calls.filter(([sql]) =>
      sql.includes('UPDATE public.tasks SET title'),
    );
  return { controller, query, inserts, edits };
}

describe('Task importance', () => {
  beforeEach(() => {
    jest
      .spyOn(taskReference, 'generateTaskReferenceId')
      .mockReturnValue('TSK-ABC123');
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([
    { supplied: {}, expected: false },
    { supplied: { isImportant: true }, expected: true },
    { supplied: { isImportant: false }, expected: false },
  ])(
    'stores $expected for a new task with $supplied',
    async ({ supplied, expected }) => {
      const { controller, query, inserts } = fixture();
      await expect(
        controller.create('auth', scope.companyId, { ...draft, ...supplied }),
      ).resolves.toMatchObject({ id: taskId, isImportant: expected });

      const [[sql, parameters]] = inserts();
      expect(sql).toContain(
        'department_id, reference_id, shop_id, is_important, status',
      );
      expect(sql).toContain("$10, $11, $12, $13, 'IN_PROGRESS'");
      expect(parameters).toEqual([
        scope.companyId,
        actor.id,
        'WEB',
        null,
        draft.title,
        '',
        null,
        null,
        null,
        departmentId,
        'TSK-ABC123',
        shopId,
        expected,
      ]);
      expect(query.mock.calls).toContainEqual([
        expect.stringContaining('AS valid_shop'),
        [scope.companyId, shopId, departmentId],
      ]);
      expect(query.mock.calls).toContainEqual([
        expect.stringContaining('t.is_important AS "isImportant"'),
        expect.arrayContaining([scope.companyId, taskId]),
      ]);
    },
  );

  it.each([
    { before: true, supplied: {}, expected: true, writesImportance: false },
    {
      before: false,
      supplied: { isImportant: true },
      expected: true,
      writesImportance: true,
    },
    {
      before: true,
      supplied: { isImportant: false },
      expected: false,
      writesImportance: true,
    },
  ])(
    'returns $expected when editing a task with $supplied',
    async ({ before, supplied, expected, writesImportance }) => {
      const { controller, edits } = fixture({ before });
      await expect(
        controller.update('auth', scope.companyId, taskId, {
          ...draft,
          ...supplied,
        }),
      ).resolves.toMatchObject({ id: taskId, isImportant: expected });
      const [[sql, parameters]] = edits();
      expect(sql).toContain('WHERE company_id = $1 AND id = $2');
      expect(sql).toContain('shop_id = $10');
      expect(sql.includes('is_important = $11')).toBe(writesImportance);
      expect(parameters).toEqual([
        scope.companyId,
        taskId,
        draft.title,
        '',
        null,
        null,
        null,
        departmentId,
        false,
        shopId,
        ...(writesImportance ? [expected] : []),
      ]);
    },
  );

  it('writes each batch item independently', async () => {
    const { controller, inserts } = fixture();
    await expect(
      controller.create('auth', scope.companyId, {
        items: [
          draft,
          { ...draft, shopId: undefined, isImportant: true },
          { ...draft, isImportant: false },
        ],
      }),
    ).resolves.toEqual({ ids: taskIds });
    const writes = inserts();
    expect(writes.map(([, parameters]) => parameters.at(-1))).toEqual([
      false,
      true,
      false,
    ]);
    const [inferredShopSql, inferredShopParameters] = writes[1];
    expect(inferredShopSql).toContain(
      "$11, (SELECT subcategory_id FROM public.departments WHERE company_id = $1 AND id = $10), $12, 'IN_PROGRESS'",
    );
    expect(inferredShopParameters.slice(9)).toEqual([
      departmentId,
      'TSK-ABC123',
      true,
    ]);
  });

  it('ignores obsolete priority input and never uses it in task SQL', async () => {
    const { controller, query, edits } = fixture();
    const olderDraft = { ...draft, priority: 'CRITICAL' };
    await expect(
      controller.create('auth', scope.companyId, olderDraft),
    ).resolves.toEqual({ id: taskId, isImportant: false });
    await expect(
      controller.update('auth', scope.companyId, taskId, {
        ...olderDraft,
        isImportant: true,
      }),
    ).resolves.toEqual({ id: taskId, isImportant: true });
    const [[edit, editParameters]] = edits();
    expect(edit).toContain('shop_id = $10, is_important = $11');
    expect(editParameters.slice(9)).toEqual([shopId, true]);
    expect(query.mock.calls.map(([sql]) => sql).join('\n')).not.toMatch(
      /\bpriority\b/i,
    );
  });

  it('rejects a shop outside the company before saving an important task', async () => {
    const { controller, inserts } = fixture();
    await expect(
      controller.create('auth', scope.companyId, {
        ...draft,
        shopId: taskIds[1],
        isImportant: true,
      }),
    ).rejects.toThrow('Choose a shop in this company.');
    expect(inserts()).toHaveLength(0);
  });

  it.each([
    { input: null },
    { input: 'true' },
    { input: 1 },
    { input: [] },
    { input: {} },
  ])('rejects an invalid isImportant value $input', async ({ input }) => {
    const { controller, inserts, edits } = fixture();
    const invalid = { ...draft, isImportant: input };
    await expect(
      controller.create('auth', scope.companyId, invalid),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.update('auth', scope.companyId, taskId, invalid),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(inserts()).toHaveLength(0);
    expect(edits()).toHaveLength(0);
  });

  it('keeps normal tasks usable before migration and rejects marking them important without storage', async () => {
    const { controller, query, inserts, edits } = fixture({
      importanceAvailable: false,
    });
    await expect(
      controller.create('auth', scope.companyId, draft),
    ).resolves.toMatchObject({ isImportant: false });
    expect(inserts()[0][0]).not.toContain(', is_important,');
    expect(query.mock.calls).toContainEqual([
      expect.stringContaining('false AS "isImportant"'),
      expect.arrayContaining([scope.companyId, taskId]),
    ]);
    await expect(
      controller.update('auth', scope.companyId, taskId, {
        ...draft,
        isImportant: false,
      }),
    ).resolves.toMatchObject({ isImportant: false });
    expect(edits()[0][0]).not.toContain('is_important = ');

    const important = { ...draft, isImportant: true };
    await expect(
      controller.create('auth', scope.companyId, important),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      controller.update('auth', scope.companyId, taskId, important),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(inserts()).toHaveLength(1);
    expect(edits()).toHaveLength(1);
  });
});
