import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { CoreService } from '../core/core.service';
import { TaskRecurrenceService } from './task-recurrence.service';
import type { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

const companyId = '00000000-0000-0000-0000-000000000001';
const adminId = '00000000-0000-0000-0000-000000000002';
const supervisorId = '00000000-0000-0000-0000-000000000003';
const scheduleId = '00000000-0000-0000-0000-000000000004';
const secondScheduleId = '00000000-0000-0000-0000-000000000005';
const taskId = '00000000-0000-0000-0000-000000000006';
const departmentId = '00000000-0000-0000-0000-000000000007';
const temporaryId = '00000000-0000-0000-0000-000000000008';
const requestId = '00000000-0000-0000-0000-000000000009';
const stored = {
  id: scheduleId,
  companyId,
  createdByUserId: adminId,
  title: 'Set up the counter',
  description: '',
  departmentId,
  shopId: null,
  assignedEmployeeIds: [],
  temporaryEmployeeIds: [temporaryId],
  targetQuantity: null,
  quantityUnit: null,
  isImportant: false,
  repeat: {
    frequency: 'DAILY',
    weekdays: [],
    monthDays: [],
    missingDatePolicy: null,
    startDate: '2026-12-10',
    endDate: null,
    dueAfterDays: 1,
    dueTime: '09:00',
  },
  isActive: true,
  nextExecutionDate: '2026-12-10',
};

function harness(role = 'ADMIN') {
  const actor = { id: role === 'ADMIN' ? adminId : supervisorId, role };
  const scope = {
    companyId,
    ...(role === 'SUPERVISOR'
      ? { supervisorDepartmentIds: [departmentId] }
      : {}),
  };
  const manager = { query: jest.fn() };
  const db = { query: jest.fn() };
  const enqueue = jest.fn();
  const core = {
    actor: jest.fn().mockResolvedValue(actor),
    requireTaskManager: jest.fn(CoreService.prototype.requireTaskManager),
    scoped: jest.fn((_actor, _company, _ownerOnly, operation) =>
      operation(manager, scope),
    ),
    db: jest.fn().mockResolvedValue(db),
    taskScheduleActor: jest.fn().mockResolvedValue(actor),
    scopeInTransaction: jest.fn().mockResolvedValue(scope),
  };
  const tasks = {
    validateCreationDraft: jest
      .fn()
      .mockResolvedValue({ placement: { departmentId } }),
    createInCompany: jest.fn().mockResolvedValue({ id: taskId }),
    writeWithAssignmentNotifications: jest.fn((_actor, _company, operation) =>
      operation(manager, scope, enqueue),
    ),
  };
  const service = new TaskRecurrenceService(
    core as unknown as CoreService,
    tasks as unknown as TaskService,
  );
  return { service, core, tasks, db, manager, actor, scope, enqueue };
}

describe('Repeat task management', () => {
  it('replays the same creation request without creating a task or schedule again', async () => {
    const { service, tasks, manager } = harness();
    manager.query.mockResolvedValueOnce([stored]);
    await expect(
      service.create('auth', companyId, { ...stored, requestId }),
    ).resolves.toBe(stored);
    expect(manager.query).toHaveBeenCalledTimes(1);
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining(
        'r.request_id = $4 AND r.created_by_user_id = $5',
      ),
      [companyId, null, [], requestId, adminId],
    );
    expect(tasks.validateCreationDraft).not.toHaveBeenCalled();
    expect(tasks.createInCompany).not.toHaveBeenCalled();
  });

  it('rejects Employee access and restricts Supervisor reads by owner and department', async () => {
    const employee = harness('EMPLOYEE');
    await expect(
      employee.service.list('auth', companyId),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(employee.manager.query).not.toHaveBeenCalled();

    const supervisor = harness('SUPERVISOR');
    supervisor.manager.query.mockResolvedValueOnce([]);
    await expect(supervisor.service.list('auth', companyId)).resolves.toEqual(
      [],
    );
    expect(supervisor.manager.query).toHaveBeenCalledWith(
      expect.stringContaining(
        'r.created_by_user_id = $2 AND r.department_id = ANY($3::uuid[])',
      ),
      [companyId, supervisorId, [departmentId]],
    );
  });

  it('requires a department when a Supervisor creates a repeat task', async () => {
    const { service, tasks, manager } = harness('SUPERVISOR');
    tasks.validateCreationDraft.mockResolvedValueOnce({ placement: null });
    await expect(
      service.create('auth', companyId, {
        ...stored,
        repeat: { ...stored.repeat, startDate: '2099-01-01' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(manager.query).not.toHaveBeenCalled();
  });

  it.each([
    {
      repeat: { frequency: 'DAILY' },
      startDate: '2026-12-13',
      nextDate: '2026-12-14',
    },
    {
      repeat: { frequency: 'WEEKLY', weekdays: [6, 2] },
      startDate: '2026-12-13',
      nextDate: '2026-12-15',
    },
    {
      repeat: { frequency: 'MONTHLY', monthDays: [27, 15] },
      startDate: '2026-12-13',
      nextDate: '2026-12-15',
    },
  ])(
    'saves the $repeat.frequency dates and initial execution in Kolkata',
    async ({ repeat, startDate, nextDate }) => {
      jest.useFakeTimers({ now: new Date('2026-12-12T18:29:00Z') });
      try {
        const { service, tasks, manager } = harness();
        tasks.validateCreationDraft.mockResolvedValueOnce({
          placement: { departmentId },
          shop: null,
        });
        manager.query
          .mockResolvedValueOnce([{ id: scheduleId }])
          .mockResolvedValueOnce([stored]);

        await service.create('auth', companyId, { ...stored, repeat });

        const [sql, params] = manager.query.mock.calls[0];
        expect(sql).toContain('frequency, weekdays, month_days');
        expect(params.slice(12)).toEqual([
          repeat.frequency,
          repeat.weekdays ? [2, 6] : [],
          repeat.monthDays ? [15, 27] : [],
          null,
          startDate,
          null,
          null,
          null,
          nextDate,
        ]);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('replays a saved request even if its implicit start boundary has passed its end date', async () => {
    const { service, manager, tasks } = harness();
    manager.query.mockResolvedValueOnce([stored]);
    await expect(
      service.create('auth', companyId, {
        ...stored,
        repeat: { frequency: 'DAILY', endDate: '2000-01-01' },
        requestId,
      }),
    ).resolves.toEqual(stored);
    expect(tasks.validateCreationDraft).not.toHaveBeenCalled();
  });

  it('preserves the pending date when paused or resumed and revalidates temporary assignees', async () => {
    const { service, tasks, manager, actor, scope } = harness();
    const paused = { ...stored, isActive: false };
    manager.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([stored])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([paused])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([paused])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([stored]);
    await expect(
      service.setActive('auth', companyId, scheduleId, false),
    ).resolves.toEqual(paused);
    await expect(
      service.setActive('auth', companyId, scheduleId, true),
    ).resolves.toEqual(stored);
    expect(tasks.validateCreationDraft).toHaveBeenCalledWith(
      manager,
      actor,
      scope,
      paused,
    );
    expect(manager.query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining(
        'SET is_active = $3, updated_at = clock_timestamp()',
      ),
      [companyId, scheduleId, false],
    );
    expect(manager.query).toHaveBeenNthCalledWith(
      7,
      expect.stringContaining(
        'SET is_active = $3, updated_at = clock_timestamp()',
      ),
      [companyId, scheduleId, true],
    );
  });

  it('requires a new schedule date before resuming an ended repeat task', async () => {
    const { service, manager } = harness();
    manager.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { ...stored, nextExecutionDate: null, isActive: false },
      ]);
    await expect(
      service.setActive('auth', companyId, scheduleId, true),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(manager.query).toHaveBeenCalledTimes(2);
  });

  it('reschedules after generated dates and validates an Admin edit against the original Supervisor', async () => {
    const { service, core, manager, tasks } = harness();
    const creator = { id: supervisorId, role: 'SUPERVISOR' };
    const creatorScope = { companyId, supervisorDepartmentIds: [departmentId] };
    const prior = { ...stored, createdByUserId: supervisorId };
    const draft = {
      ...prior,
      repeat: { ...prior.repeat, startDate: '2099-01-01' },
    };
    const updated = { ...draft, nextExecutionDate: '2099-01-03' };
    core.taskScheduleActor.mockResolvedValueOnce(creator);
    core.scopeInTransaction.mockResolvedValueOnce(creatorScope);
    tasks.validateCreationDraft.mockResolvedValueOnce({
      placement: { departmentId },
      shop: null,
    });
    manager.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([prior])
      .mockResolvedValueOnce([{ lastDate: '2099-01-02' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([updated]);

    await expect(
      service.update('auth', companyId, scheduleId, draft),
    ).resolves.toEqual(updated);

    expect(tasks.validateCreationDraft).toHaveBeenCalledWith(
      manager,
      creator,
      creatorScope,
      draft,
    );
    expect(manager.query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('max(scheduled_date)'),
      [companyId, scheduleId],
    );
    const [, updateParams] = manager.query.mock.calls[3];
    expect(updateParams.slice(0, 3)).toEqual([
      companyId,
      scheduleId,
      supervisorId,
    ]);
    expect(updateParams.at(-1)).toEqual('2099-01-03');
  });
});

describe('Repeat task generation', () => {
  const candidate = {
    id: scheduleId,
    companyId,
    createdByUserId: adminId,
    scheduledDate: '2026-12-10',
  };
  const now = new Date('2026-12-11T18:30:00Z');

  it('generates a missed date through the normal task service with its original creator and temporary assignee', async () => {
    const { service, core, db, tasks, manager, actor, scope, enqueue } =
      harness();
    db.query.mockResolvedValueOnce([candidate]);
    manager.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([stored])
      .mockResolvedValue([]);

    await service.runDue(now);

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('WHERE is_active AND next_execution_date <= $1'),
      ['2026-12-12', null, 25],
    );
    expect(core.taskScheduleActor).toHaveBeenCalledWith(adminId);
    expect(tasks.createInCompany).toHaveBeenCalledWith(
      manager,
      actor,
      scope,
      expect.objectContaining({
        temporaryEmployeeIds: [temporaryId],
        dueDate: '2026-12-11T03:30:00.000Z',
      }),
      undefined,
      enqueue,
    );
    expect(manager.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('FOR UPDATE OF r SKIP LOCKED'),
      [companyId, scheduleId, '2026-12-10'],
    );
    expect(manager.query).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining('INSERT INTO public.task_recurrence_executions'),
      [companyId, scheduleId, '2026-12-10', taskId],
    );
    expect(manager.query).toHaveBeenNthCalledWith(
      5,
      expect.stringContaining('SET next_execution_date = $3'),
      [companyId, scheduleId, '2026-12-11'],
    );
  });

  it('skips a schedule it cannot claim and advances already recorded dates without duplicating tasks', async () => {
    const { service, db, tasks, manager } = harness();
    db.query.mockResolvedValue([candidate]);
    manager.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([stored])
      .mockResolvedValueOnce([{ task_id: taskId }])
      .mockResolvedValue([]);

    await service.runDue(now);
    await service.runDue(now);

    expect(tasks.createInCompany).not.toHaveBeenCalled();
    expect(manager.query).toHaveBeenCalledTimes(8);
    expect(manager.query).toHaveBeenNthCalledWith(
      6,
      expect.stringContaining('SET next_execution_date = $3'),
      [companyId, scheduleId, '2026-12-11'],
    );
  });

  it('catches up several dates from the persisted cursor within a bounded poll', async () => {
    const { service, db, tasks, manager } = harness();
    const firstDate = '2026-11-02';
    db.query.mockResolvedValueOnce([
      { ...candidate, scheduledDate: firstDate },
    ]);
    manager.query.mockImplementation(async (sql: string, params: string[]) =>
      sql.includes('FOR UPDATE OF r SKIP LOCKED')
        ? [
            {
              ...stored,
              repeat: { ...stored.repeat, startDate: firstDate },
              nextExecutionDate: params[2],
            },
          ]
        : [],
    );

    await service.runDue(now);

    expect(tasks.createInCompany).toHaveBeenCalledTimes(25);
    expect(manager.query).toHaveBeenLastCalledWith(
      expect.stringContaining('SET next_execution_date = $3'),
      [companyId, scheduleId, '2026-12-01'],
    );
  });

  it('advances a saved Daily Sunday cursor without generating or touching a task', async () => {
    const { service, db, tasks, manager } = harness();
    const sunday = '2026-12-13';
    db.query.mockResolvedValueOnce([{ ...candidate, scheduledDate: sunday }]);
    manager.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...stored, nextExecutionDate: sunday }])
      .mockResolvedValueOnce([]);

    await service.runDue(new Date('2026-12-13T12:00:00Z'));

    expect(tasks.createInCompany).not.toHaveBeenCalled();
    expect(manager.query).toHaveBeenCalledTimes(3);
    expect(manager.query).toHaveBeenLastCalledWith(
      expect.stringContaining('SET next_execution_date = $3'),
      [companyId, scheduleId, '2026-12-14'],
    );
  });

  it('generates monthly selections with one occurrence when multiple dates use the last day', async () => {
    const { service, db, tasks, manager } = harness();
    const firstDate = '2027-02-15';
    const monthly = {
      ...stored,
      repeat: {
        ...stored.repeat,
        frequency: 'MONTHLY',
        monthDays: [15, 29, 31],
        missingDatePolicy: 'LAST_DAY',
      },
    };
    db.query.mockResolvedValueOnce([
      { ...candidate, scheduledDate: firstDate },
    ]);
    manager.query.mockImplementation(async (sql: string, params: string[]) =>
      sql.includes('FOR UPDATE OF r SKIP LOCKED')
        ? [{ ...monthly, nextExecutionDate: params[2] }]
        : [],
    );

    await service.runDue(new Date('2027-02-28T12:00:00Z'));

    expect(tasks.createInCompany).toHaveBeenCalledTimes(2);
    expect(
      manager.query.mock.calls
        .filter(([sql]) =>
          sql.includes('INSERT INTO public.task_recurrence_executions'),
        )
        .map(([, params]) => params[2]),
    ).toEqual([firstDate, '2027-02-28']);
    expect(manager.query).toHaveBeenLastCalledWith(
      expect.stringContaining('SET next_execution_date = $3'),
      [companyId, scheduleId, '2027-03-15'],
    );
  });

  it('leaves a failed occurrence pending and continues with other schedules in the same poll', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    try {
      const { service, db, tasks, manager } = harness();
      db.query.mockResolvedValueOnce([
        candidate,
        { ...candidate, id: secondScheduleId },
      ]);
      manager.query
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([stored])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ ...stored, id: secondScheduleId }])
        .mockResolvedValue([]);
      tasks.createInCompany.mockRejectedValueOnce(new BadRequestException());

      await service.runDue(now);

      expect(tasks.createInCompany).toHaveBeenCalledTimes(2);
      expect(manager.query).toHaveBeenCalledTimes(10);
      expect(manager.query).toHaveBeenNthCalledWith(
        7,
        expect.stringContaining(
          'INSERT INTO public.task_recurrence_executions',
        ),
        [companyId, secondScheduleId, '2026-12-10', taskId],
      );
      expect(manager.query).toHaveBeenNthCalledWith(
        8,
        expect.stringContaining('SET next_execution_date = $3'),
        [companyId, secondScheduleId, '2026-12-11'],
      );
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
