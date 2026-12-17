import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import type { EmployeeAssignmentNotifications } from '../whatsapp/employee-assignment-notifications.service';
import type { SupervisorAssignmentNotifications } from '../whatsapp/supervisor-assignment-notifications.service';
import { TaskController } from './task.controller';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const uuid = (sequence: number) =>
  `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;

const admin: Actor = {
  id: uuid(1),
  role: 'ADMIN',
  display_name: 'Task administrator',
  email: 'task-admin@example.test',
  auth_version: 1,
};
const companyId = uuid(2);
const departmentId = uuid(3);
const employeeId = uuid(4);
const temporaryEmployeeId = uuid(5);
const taskId = uuid(6);
const internalAssignmentId = uuid(7);
const temporaryAssignmentId = uuid(8);
const employeeIntentId = uuid(9);
const supervisorIntentId = uuid(10);
const otherDepartmentId = uuid(11);
const supervisorEmployeeId = uuid(12);
const supervisor: Actor = { ...admin, id: uuid(13), role: 'SUPERVISOR' };
const draft = { title: 'Check stock', departmentId };

type TemporaryEmployee = {
  id: string;
  companyId: string;
  departmentId: string;
  active: boolean;
};

function fixture(actor = admin, withTemporaryAssignment = false) {
  const scope: WorkScope = {
    companyId,
    companyName: 'Fixture',
    employeeId: actor.role === 'SUPERVISOR' ? supervisorEmployeeId : null,
    ...(actor.role === 'SUPERVISOR' && {
      supervisorDepartmentIds: [departmentId],
    }),
  };
  const temporaryEmployee: TemporaryEmployee = {
    id: temporaryEmployeeId,
    companyId,
    departmentId,
    active: true,
  };
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
    async (sql, params = []) => {
      if (sql.startsWith('SELECT id FROM public.companies')) return [];
      if (sql.startsWith('SELECT d.id FROM public.departments'))
        return [departmentId, otherDepartmentId].includes(String(params[1]))
          ? [{ id: params[1] }]
          : [];
      if (sql.startsWith('SELECT e.id, e.name, e.is_active'))
        return (params[3] as string[]).includes(employeeId)
          ? [{ id: employeeId }]
          : [];
      if (
        sql.startsWith('SELECT') &&
        sql.includes('FROM public.temporary_employees')
      ) {
        const [company, department, selected] = params as [
          string,
          string,
          string[],
        ];
        return company === temporaryEmployee.companyId &&
          department === temporaryEmployee.departmentId &&
          selected.includes(temporaryEmployee.id) &&
          temporaryEmployee.active
          ? [{ id: temporaryEmployee.id }]
          : [];
      }
      if (sql.includes("to_regclass('public.task_assignment_notifications')"))
        return [{ available: false }];
      if (sql.includes('FROM pg_catalog.pg_attribute'))
        return [{ importanceAvailable: true, temporaryAvailable: true }];
      if (sql.startsWith('SELECT id, status, department_id FROM public.tasks'))
        return [
          { id: taskId, status: 'IN_PROGRESS', department_id: departmentId },
        ];
      if (
        sql.startsWith('SELECT id, employee_id') &&
        sql.includes('FROM public.task_assignments')
      )
        return [
          {
            id: internalAssignmentId,
            employee_id: employeeId,
            temporary_employee_id: null,
          },
          ...(withTemporaryAssignment
            ? [
                {
                  id: temporaryAssignmentId,
                  employee_id: null,
                  temporary_employee_id: temporaryEmployeeId,
                },
              ]
            : []),
        ];
      if (sql.startsWith('SELECT DISTINCT recipient.id')) return [];
      if (sql.startsWith('SELECT DISTINCT source.employee_id')) return [];
      if (sql.startsWith('INSERT INTO public.tasks'))
        return [{ id: taskId, referenceId: 'TSK-ABC123' }];
      if (sql.startsWith('INSERT INTO public.task_assignments')) {
        const ids = params.find(Array.isArray) as string[];
        return ids.map((assignee) => ({
          id:
            assignee === employeeId
              ? internalAssignmentId
              : temporaryAssignmentId,
        }));
      }
      if (sql.includes('ORDER BY t.created_at DESC, t.id'))
        return [{ id: taskId }];
      if (
        sql.includes('INSERT INTO public.task_assignment_history') ||
        sql.startsWith('WITH state AS (') ||
        sql.startsWith('UPDATE public.tasks SET title') ||
        sql.startsWith('UPDATE public.task_assignments SET unassigned_at')
      )
        return [];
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
  const employeeNotifications = {
    enqueue: jest.fn().mockResolvedValue([employeeIntentId]),
    dispatch: jest.fn().mockResolvedValue(undefined),
  };
  const supervisorNotifications = {
    enqueue: jest.fn().mockResolvedValue([supervisorIntentId]),
    dispatch: jest.fn().mockResolvedValue(undefined),
  };
  const service = new TaskService(
    core,
    supervisorNotifications as unknown as SupervisorAssignmentNotifications,
    employeeNotifications as unknown as EmployeeAssignmentNotifications,
  );
  const tasks = new TaskController(service);
  return {
    create: (body: Parameters<TaskController['create']>[2]) =>
      tasks.create('session', companyId, body),
    update: (body: Parameters<TaskController['update']>[3]) =>
      tasks.update('session', companyId, taskId, body),
    temporaryEmployee,
    service,
    scope,
    manager,
    query,
    employeeNotifications,
    supervisorNotifications,
  };
}

describe('temporary task assignment', () => {
  it('rejects archive, then assigns the same directory record after restoration without a WhatsApp intent', async () => {
    const {
      create,
      temporaryEmployee,
      query,
      employeeNotifications,
      supervisorNotifications,
    } = fixture();
    temporaryEmployee.active = false;
    const body = { ...draft, temporaryEmployeeIds: [temporaryEmployeeId] };

    await expect(create(body)).rejects.toMatchObject({ status: 400 });
    expect(
      query.mock.calls.some(([sql]) =>
        sql.startsWith('INSERT INTO public.tasks'),
      ),
    ).toBe(false);

    temporaryEmployee.active = true;
    await expect(create(body)).resolves.toEqual({ id: taskId });
    const [validation, parameters] = query.mock.calls.find(
      ([sql]) =>
        sql.startsWith('SELECT') &&
        sql.includes('FROM public.temporary_employees'),
    );
    expect(validation).toMatch(/\bcompany_id\s*=\s*\$1/);
    expect(validation).toMatch(/\bdepartment_id\s*=\s*\$2/);
    expect(validation).toMatch(/\bAND (?:\w+\.)?is_active\b/);
    expect(validation).toContain('FOR SHARE');
    expect(parameters).toEqual([
      companyId,
      departmentId,
      [temporaryEmployeeId],
    ]);
    expect(query).toHaveBeenCalledWith(
      expect.stringMatching(
        /INSERT INTO public\.task_assignments[\s\S]*temporary_employee_id/,
      ),
      expect.arrayContaining([
        companyId,
        taskId,
        admin.id,
        [temporaryEmployeeId],
      ]),
    );
    expect(employeeNotifications.enqueue).not.toHaveBeenCalled();
    expect(employeeNotifications.dispatch).not.toHaveBeenCalled();
    expect(supervisorNotifications.enqueue).not.toHaveBeenCalled();
    expect(supervisorNotifications.dispatch).not.toHaveBeenCalled();
  });

  it.each(['id', 'companyId', 'departmentId'] as const)(
    'rejects an otherwise active directory record with a different %s',
    async (field) => {
      const { create, temporaryEmployee, query } = fixture();
      temporaryEmployee[field] = uuid(90);
      await expect(
        create({
          ...draft,
          temporaryEmployeeIds: [temporaryEmployeeId],
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(
        query.mock.calls.some(([sql]) =>
          sql.startsWith('INSERT INTO public.tasks'),
        ),
      ).toBe(false);
    },
  );

  it('rejects a malformed temporary identifier', async () => {
    const { create, query } = fixture();
    await expect(
      create({
        ...draft,
        temporaryEmployeeIds: ['invalid-id'],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

  it('derives a solo Supervisor department when omitted and rejects a forged department', async () => {
    const { create, query } = fixture(supervisor);
    const body = {
      title: draft.title,
      temporaryEmployeeIds: [temporaryEmployeeId],
    };
    await expect(
      create({ ...body, departmentId: otherDepartmentId }),
    ).rejects.toMatchObject({ status: 403 });
    expect(
      query.mock.calls.some(([sql]) =>
        sql.startsWith('INSERT INTO public.tasks'),
      ),
    ).toBe(false);

    await expect(create(body)).resolves.toEqual({ id: taskId });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('FROM public.temporary_employees'),
      [companyId, departmentId, [temporaryEmployeeId]],
    );
  });

  it('enqueues and dispatches only the internal assignment on a mixed task', async () => {
    const { create, manager, employeeNotifications, supervisorNotifications } =
      fixture();
    await expect(
      create({
        ...draft,
        assignedEmployeeIds: [employeeId],
        temporaryEmployeeIds: [temporaryEmployeeId],
      }),
    ).resolves.toEqual({ id: taskId });
    for (const [notification, intent] of [
      [employeeNotifications, employeeIntentId],
      [supervisorNotifications, supervisorIntentId],
    ] as const) {
      expect(notification.enqueue).toHaveBeenCalledTimes(1);
      expect(notification.enqueue).toHaveBeenCalledWith(
        manager,
        companyId,
        admin,
        [internalAssignmentId],
      );
      expect(notification.dispatch).toHaveBeenCalledTimes(1);
      expect(notification.dispatch).toHaveBeenCalledWith(admin, companyId, [
        intent,
      ]);
    }
  });

  it('keeps existing archived assignments on ordinary edits and only retires explicitly removed assignments', async () => {
    const { update, temporaryEmployee, query, employeeNotifications } = fixture(
      admin,
      true,
    );
    temporaryEmployee.active = false;
    await expect(
      update({ ...draft, assignedEmployeeIds: [employeeId] }),
    ).resolves.toEqual({ id: taskId });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(
        'UPDATE public.task_assignments SET unassigned_at',
      ),
      [companyId, taskId, []],
    );
    expect(query).not.toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO public.task_assignment_history'),
      expect.any(Array),
    );
    expect(query).not.toHaveBeenCalledWith(
      expect.stringMatching(
        /INSERT INTO public\.task_assignments[\s\S]*temporary_employee_id/,
      ),
      expect.any(Array),
    );
    query.mockClear();

    await expect(
      update({ ...draft, temporaryEmployeeIds: [] }),
    ).resolves.toEqual({ id: taskId });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(
        'UPDATE public.task_assignments SET unassigned_at',
      ),
      [companyId, taskId, [temporaryAssignmentId]],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO public.task_assignment_history'),
      [
        companyId,
        taskId,
        admin.id,
        [employeeId],
        [employeeId],
        departmentId,
        [temporaryEmployeeId],
        [],
      ],
    );
    expect(employeeNotifications.enqueue).not.toHaveBeenCalled();
  });

  it.each([admin, supervisor])(
    'applies task visibility and assignment history scope for a $role',
    async (actor) => {
      const { manager, query, scope, service } = fixture(actor);
      const temporaryEmployeeAssignments = [
        { id: temporaryAssignmentId, unassignedAt: '2026-12-02T00:00:00Z' },
      ];
      const summary = {
        totalTasks: 2,
        completedTasks: 1,
        inProgressTasks: 0,
        remainingTasks: 0,
        activeTasks: 0,
        historicalTasks: 2,
        incompleteActiveTasks: 0,
      };
      query
        .mockResolvedValueOnce([{ reschedulesAvailable: true }])
        .mockResolvedValueOnce([summary])
        .mockResolvedValueOnce([
          { id: taskId, temporaryEmployeeAssignments, __total: 2, __page: 2 },
        ]);

      await expect(
        service.readTemporaryEmployeeTasks(
          manager,
          scope,
          temporaryEmployeeId,
          {
            page: '2',
            perPage: '1',
          },
        ),
      ).resolves.toEqual({
        items: [{ id: taskId, temporaryEmployeeAssignments }],
        total: 2,
        page: 2,
        perPage: 1,
        summary,
      });

      const [, [summarySql, summaryParameters], [pageSql, parameters]] =
        query.mock.calls;
      expect(summarySql).toContain('hold_request.assignment_id = a.id');
      expect(pageSql).toContain('COALESCE(a.rescheduled_due_at, task.due_at)');
      expect(summarySql).toContain('SELECT DISTINCT ON (a.task_id)');
      expect(summarySql).toContain('count(DISTINCT a.task_id)');
      expect(summaryParameters).toEqual([
        scope.companyId,
        temporaryEmployeeId,
        scope.employeeId,
      ]);
      expect(pageSql).toContain(
        'WHERE a.company_id = $1 AND a.temporary_employee_id = $2',
      );
      expect(pageSql).toContain('viewer.user_id = responsible.user_id');
      expect(pageSql).toContain(
        "viewer.employee_id = $3 AND viewer.role = 'SUPERVISOR'",
      );
      expect(pageSql).toContain('a.unassigned_at');
      expect(parameters).toEqual([
        scope.companyId,
        temporaryEmployeeId,
        scope.employeeId,
        scope.companyName,
        1,
        2,
      ]);
    },
  );
});
