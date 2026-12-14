import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import {
  addHierarchyUpdate,
  rejectionTargets,
  rejectHierarchyItems,
  submitHierarchyReport,
} from './task-hierarchy';
import type { Actor, WorkScope } from '../core/core.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const first = 'de5cbc21-d475-4ddf-9271-4942fb4ebb2b';
const second = 'e68ef50a-abd0-488b-bf76-a76abbac77cb';

describe('task hierarchy review', () => {
  it('normalizes common and individual remarks into ordered revision targets', () => {
    const items = [
      { itemId: second, revision: 8 },
      { itemId: first.toUpperCase(), revision: 2 },
    ];
    expect(
      rejectionTargets({ items, commonRemark: '  Add evidence  ' }, true),
    ).toEqual([
      { itemId: first, revision: 2, remark: 'Add evidence' },
      { itemId: second, revision: 8, remark: 'Add evidence' },
    ]);
    expect(
      rejectionTargets(
        {
          items: [
            { ...items[0], remark: 'Clarify the result' },
            { ...items[1], remark: 'Attach proof' },
          ],
        },
        true,
      ),
    ).toEqual([
      { itemId: first, revision: 2, remark: 'Attach proof' },
      { itemId: second, revision: 8, remark: 'Clarify the result' },
    ]);
  });

  it.each([
    { items: [] },
    {
      items: [
        { itemId: first, revision: 1 },
        { itemId: first.toUpperCase(), revision: 2 },
      ],
      commonRemark: 'Duplicate',
    },
    {
      items: [{ itemId: first, revision: 0 }],
      commonRemark: 'Invalid revision',
    },
    {
      items: [{ itemId: first, revision: '2' }],
      commonRemark: 'Invalid revision',
    },
    { items: [{ itemId: first, revision: 1 }], commonRemark: '   ' },
    { items: [{ itemId: first, revision: 1 }], commonRemark: 'x'.repeat(2001) },
    {
      items: [{ itemId: first, revision: 1, remark: 'Individual' }],
      commonRemark: 'Common',
    },
  ])('rejects ambiguous or invalid bulk inputs', (body) => {
    expect(() => rejectionTargets(body, true)).toThrow(BadRequestException);
  });

  it('requires a nonblank individual remark', () => {
    expect(() =>
      rejectionTargets({ itemId: first, revision: 1 }, false),
    ).toThrow(BadRequestException);
    expect(() =>
      rejectionTargets({ itemId: first, revision: 1, remark: '  \t' }, false),
    ).toThrow(BadRequestException);
  });

  it('restricts Supervisors’ report and note operations and blocks Employee rejection', async () => {
    const query = jest.fn();
    const manager = { query } as unknown as EntityManager;
    const scope: WorkScope = {
      companyId: first,
      companyName: 'Company',
      employeeId: null,
    };
    const actor: Actor = {
      id: second,
      role: 'ADMIN',
      display_name: 'Reviewer',
      email: 'review@example.invalid',
      auth_version: 1,
    };
    await expect(
      submitHierarchyReport({ actor, scope, manager }, {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      addHierarchyUpdate({ actor, scope, manager }, {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      rejectHierarchyItems(
        { actor: { ...actor, role: 'EMPLOYEE' }, scope, manager },
        {},
        false,
        jest.fn(),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
  });

  it('routes a mixed Admin bulk rejection to the Employee or Supervisor for each item', async () => {
    const direct = {
      id: first,
      taskId: 'direct-task',
      assignmentId: 'direct-assignment',
      employeeId: 'direct-employee',
      employeeUserId: 'direct-user',
      supervisorUserId: null,
      supervisorReportId: null,
      stage: 'ADMIN_REVIEW',
      revision: 2,
      active: true,
    };
    const forwarded = {
      ...direct,
      id: second,
      taskId: 'forwarded-task',
      assignmentId: 'forwarded-assignment',
      employeeId: 'forwarded-employee',
      employeeUserId: 'forwarded-user',
      supervisorUserId: 'responsible-supervisor',
      supervisorReportId: 'frozen-report',
    };
    const actor: Actor = {
      id: 'admin-user',
      role: 'ADMIN',
      display_name: 'Reviewer',
      email: 'review@example.invalid',
      auth_version: 1,
    };
    const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
      async (sql) => {
        if (sql.includes("to_regclass('public.task_hierarchy_items')"))
          return [{ hierarchyAvailable: true }];
        if (sql.includes('FROM public.users u')) return [{ id: actor.id }];
        if (sql.includes('FROM public.task_hierarchy_items i'))
          return [direct, forwarded];
        if (sql.includes('UPDATE public.task_hierarchy_items'))
          return sql.includes('SELECT revision FROM changed')
            ? [{ revision: 3 }]
            : [[{ revision: 3 }], 1];
        return [];
      },
    );
    const manager = { query } as unknown as EntityManager;
    const scope: WorkScope = {
      companyId: first,
      companyName: 'Company',
      employeeId: null,
    };
    const rollup = jest.fn();
    await rejectHierarchyItems(
      { actor, scope, manager },
      {
        requestKey: first,
        commonRemark: 'Verify the evidence',
        items: [direct, forwarded].map(({ id, revision }) => ({
          itemId: id,
          revision,
        })),
      },
      true,
      rollup,
    );
    const assignmentLocks = query.mock.calls.filter(([sql]) =>
      sql.includes('FROM public.task_assignments WHERE'),
    );
    expect(assignmentLocks.map(([, values]) => values)).toEqual([
      [first, [direct.assignmentId]],
    ]);
    const events = query.mock.calls
      .filter(([sql]) =>
        sql.includes('INSERT INTO public.task_hierarchy_events'),
      )
      .map(([, values]) => values?.slice(6, 12));
    expect(events).toEqual([
      [
        'ADMIN_REJECTED',
        'EMPLOYEE_REWORK',
        direct.employeeUserId,
        'Verify the evidence',
        null,
        3,
      ],
      [
        'ADMIN_REJECTED',
        'SUPERVISOR_REWORK',
        forwarded.supervisorUserId,
        'Verify the evidence',
        forwarded.supervisorReportId,
        3,
      ],
      [
        'RETURNED_TO_SUPERVISOR',
        'SUPERVISOR_REWORK',
        forwarded.supervisorUserId,
        null,
        forwarded.supervisorReportId,
        3,
      ],
    ]);
    expect(rollup).toHaveBeenCalledTimes(1);
    expect(rollup).toHaveBeenCalledWith(direct.taskId);
  });

  it('denies a frozen report replay when the authorized decision IDs change', async () => {
    const localDate = '2026-12-11';
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ localDate }))
      .digest('hex');
    const actor: Actor = {
      id: second,
      role: 'SUPERVISOR',
      display_name: 'Supervisor',
      email: 'supervisor@example.invalid',
      auth_version: 1,
    };
    const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
      async (sql) => {
        if (sql.includes("to_regclass('public.task_hierarchy_items')"))
          return [{ hierarchyAvailable: true }];
        if (sql.includes('FROM public.users u')) return [{ id: actor.id }];
        if (sql.includes('FROM public.task_hierarchy_requests'))
          return [
            {
              operation: 'supervisor-report',
              fingerprint,
              response: {
                items: [],
                report: { localDate, decisions: [{ id: 'lost-scope' }] },
              },
            },
          ];
        if (sql.includes('FROM public.supervisor_task_reports r'))
          return [{ localDate, decisions: [{ id: 'new-scope' }] }];
        return [];
      },
    );
    const manager = { query } as unknown as EntityManager;
    const scope: WorkScope = {
      companyId: first,
      companyName: 'Company',
      employeeId: 'supervisor-employee',
      supervisorDepartmentIds: ['authorized-department'],
    };

    await expect(
      submitHierarchyReport(
        { actor, scope, manager },
        {
          localDate,
          requestKey: first,
        },
      ),
    ).rejects.toThrow('Supervisor report not found');
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO'))).toBe(
      false,
    );
  });
});
