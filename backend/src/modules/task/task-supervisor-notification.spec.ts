import type { DataSource, EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { EmployeeAssignmentNotifications } from '../whatsapp/employee-assignment-notifications.service';
import { MetaWhatsappClient } from '../whatsapp/meta-whatsapp.client';
import { SupervisorAssignmentNotifications } from '../whatsapp/supervisor-assignment-notifications.service';
import { TaskController } from './task.controller';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

function uuid(value: number) {
  return `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
}

const admin: Actor = {
  id: uuid(1),
  role: 'ADMIN',
  display_name: 'Dispatch Admin',
  email: 'dispatch@example.test',
  auth_version: 1,
};
const companyId = uuid(2);
const departmentId = uuid(3);
const taskId = uuid(4);
const employeeId = uuid(5);
const supervisorId = uuid(6);
const session = 'fixture-session';
const draft = {
  title: 'Check stock',
  dueDate: '2026-12-10',
  departmentId,
  assignedEmployeeIds: [supervisorId],
};
const channel = '123456';
const employeePhone = '+919000000001';
const supervisorPhone = '+919000000002';

type Assignment = { id: string; employee_id: string };

function fixture({
  failCommit = false,
  useEmployeeNotifier = false,
  meta,
}: {
  failCommit?: boolean;
  useEmployeeNotifier?: boolean;
  meta?: MetaWhatsappClient;
} = {}) {
  const scope: WorkScope = {
    companyId,
    companyName: 'Fixture company',
    employeeId: null,
  };
  let nextTask = 100;
  let nextAssignment = 200;
  const committedIntents: string[] = [];
  const notificationOrder: string[] = [];
  let pendingIntents: string[] | undefined;
  const active = new Map<string, Assignment[]>([
    [
      taskId,
      [
        {
          id: uuid(7),
          employee_id: useEmployeeNotifier ? supervisorId : employeeId,
        },
      ],
    ],
  ]);
  const query = jest.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.startsWith("SELECT to_regclass('public.task_reschedule_requests')"))
      return [{ reschedules: true }];
    if (meta && sql.includes('public.whatsapp_messages')) {
      const employeeIntent = sql.includes("'employee-assignment:'");
      if (employeeIntent || sql.includes("'supervisor-assignment:'")) {
        const ids = values[1] as string[];
        const intents = [...active.values()]
          .flat()
          .filter(
            ({ id, employee_id }) =>
              ids.includes(id) &&
              employee_id === (employeeIntent ? employeeId : supervisorId),
          )
          .map(({ id }) => ({
            id: `${employeeIntent ? 'employee' : 'supervisor'}-assignment:${id}`,
          }));
        pendingIntents?.push(...intents.map(({ id }) => id));
        return intents;
      }
      if (!committedIntents.includes(String(values[1]))) return [];
      const message = {
        title: draft.title,
        assignedBy: admin.display_name,
        dueDate: '10-12-2026',
      };
      if (sql.includes('FOR UPDATE OF n'))
        return [
          {
            ...message,
            state: 'QUEUED',
            storedChannel: channel,
            peerNumber: employeePhone,
            employeeName: 'Fixture Employee',
            departmentId,
            recipientEligible: true,
          },
        ];
      if (sql.includes('WITH eligible AS'))
        return [
          {
            ...message,
            peerNumber: supervisorPhone,
            taskId: uuid(100),
            departmentId,
            supervisorId,
            authVersion: 1,
            windowExpiresAt: new Date(Date.now() + 60_000),
          },
        ];
      return [];
    }
    if (sql.startsWith('SELECT e.id AS "employeeId", e.name'))
      return [{ employeeId: uuid(8), name: 'Forward Candidate' }];
    if (sql.includes('SELECT m.company_id FROM public.company_memberships'))
      return [{ company_id: companyId }];
    if (sql.includes('FROM public.companies c JOIN public.company_memberships'))
      return [scope];
    if (sql.includes('SELECT d.id FROM public.departments'))
      return values[1] === departmentId ? [{ id: departmentId }] : [];
    if (sql.includes('SELECT e.id, e.name, e.is_active')) {
      const ids = values[3] as string[];
      return ids
        .filter((id) => [supervisorId, employeeId].includes(id))
        .map((id) => ({ id }));
    }
    if (sql.includes('FROM pg_catalog.pg_attribute'))
      return [{ available: true }];
    if (sql.includes("to_regclass('public.task_assignment_notifications')"))
      return [{ available: true }];
    if (sql.startsWith('INSERT INTO public.task_assignment_notifications'))
      return [];
    if (sql.includes('INSERT INTO public.tasks')) {
      const id = uuid(nextTask++);
      active.set(id, []);
      return [{ id, referenceId: 'TSK-ABC123' }];
    }
    if (sql.includes('SELECT id, status, department_id FROM public.tasks'))
      return [
        { id: taskId, status: 'IN_PROGRESS', department_id: departmentId },
      ];
    if (sql.startsWith('SELECT id, employee_id FROM public.task_assignments'))
      return active.get(String(values[1])) ?? [];
    if (sql.startsWith('UPDATE public.task_assignments SET unassigned_at')) {
      const removed = values[2] as string[];
      active.set(
        String(values[1]),
        (active.get(String(values[1])) ?? []).filter(
          ({ id }) => !removed.includes(id),
        ),
      );
      return [];
    }
    if (sql.includes('INSERT INTO public.task_assignments')) {
      const task = String(values[1]);
      const assignments = active.get(task) ?? [];
      const inserted = (values[3] as string[])
        .filter(
          (employee) => !assignments.some((a) => a.employee_id === employee),
        )
        .map((employee_id) => ({ id: uuid(nextAssignment++), employee_id }));
      active.set(task, [...assignments, ...inserted]);
      return inserted;
    }
    if (sql.includes('ORDER BY t.created_at DESC, t.id'))
      return [{ id: values[2] }];
    if (
      sql.startsWith('SELECT id FROM public.companies') ||
      sql.startsWith('SELECT DISTINCT recipient.id') ||
      sql.startsWith('UPDATE public.tasks SET title') ||
      sql.startsWith('INSERT INTO public.task_assignment_history') ||
      sql.startsWith('WITH state AS (')
    )
      return [];
    throw new Error(`Unexpected task query: ${sql.split('\n')[0]}`);
  });
  const manager = { query } as unknown as EntityManager;
  const database = {
    async transaction(
      operation: (transaction: EntityManager) => Promise<unknown>,
    ) {
      pendingIntents = [];
      try {
        const result = await operation(manager);
        if (failCommit) throw new Error('Fixture commit failed');
        committedIntents.push(...pendingIntents);
        notificationOrder.push('commit');
        return result;
      } finally {
        pendingIntents = undefined;
      }
    },
  } as DataSource;
  const core = new CoreService();
  jest.spyOn(core, 'db').mockResolvedValue(database);
  jest.spyOn(core, 'actor').mockResolvedValue(admin);

  const enqueue = jest.fn(
    async (
      transaction: EntityManager,
      company: string,
      actor: Actor,
      assignmentIds: string[],
    ) => {
      expect(transaction).toBe(manager);
      expect(company).toBe(companyId);
      expect(actor).toBe(admin);
      expect(pendingIntents).toBeDefined();
      notificationOrder.push('enqueue');
      const intents = assignmentIds.map((id) => `intent:${id}`);
      pendingIntents?.push(...intents);
      return intents;
    },
  );
  const dispatch = jest.fn(
    async (actor: Actor, company: string, ids: string[]) => {
      notificationOrder.push('dispatch');
      expect(actor).toBe(admin);
      expect(company).toBe(companyId);
      expect(pendingIntents).toBeUndefined();
      expect(committedIntents).toEqual(expect.arrayContaining(ids));
    },
  );
  const notifications = { enqueue, dispatch };
  const controller = new TaskController(
    new TaskService(
      core,
      meta
        ? new SupervisorAssignmentNotifications(core, meta)
        : useEmployeeNotifier
          ? undefined
          : (notifications as unknown as SupervisorAssignmentNotifications),
      meta
        ? new EmployeeAssignmentNotifications(core, meta)
        : useEmployeeNotifier
          ? (notifications as unknown as EmployeeAssignmentNotifications)
          : undefined,
    ),
  );
  return { controller, enqueue, dispatch, committedIntents, notificationOrder };
}

describe('WhatsApp assignment notification recovery', () => {
  function replayFixture(
    rows: { id: string; recipientRole: 'EMPLOYEE' | 'SUPERVISOR' }[],
  ) {
    let inTransaction = false;
    const core = new CoreService();
    const manager = {
      query: jest.fn<Promise<typeof rows>, [string, unknown[]]>(
        async () => rows,
      ),
    };
    jest
      .spyOn(core, 'scoped')
      .mockImplementation(async (actor, _, __, read) => {
        inTransaction = true;
        try {
          return await read(manager as unknown as EntityManager, {
            companyId,
            companyName: 'Fixture company',
            employeeId: actor.role === 'SUPERVISOR' ? supervisorId : null,
          });
        } finally {
          inTransaction = false;
        }
      });
    const enqueue = jest.fn();
    const dispatchEmployee = jest.fn(async () =>
      expect(inTransaction).toBe(false),
    );
    const dispatchSupervisor = jest.fn(async () =>
      expect(inTransaction).toBe(false),
    );
    const tasks = new TaskService(
      core,
      {
        enqueue,
        dispatch: dispatchSupervisor,
      } as unknown as SupervisorAssignmentNotifications,
      {
        enqueue,
        dispatch: dispatchEmployee,
      } as unknown as EmployeeAssignmentNotifications,
    );
    return {
      tasks,
      query: manager.query,
      enqueue,
      dispatchEmployee,
      dispatchSupervisor,
    };
  }

  it('resumes only the actor’s queued assignment intents for the existing WhatsApp task', async () => {
    const fixture = replayFixture([
      { id: uuid(50), recipientRole: 'EMPLOYEE' },
      { id: uuid(51), recipientRole: 'SUPERVISOR' },
    ]);
    await fixture.tasks.resumeWhatsAppAssignmentNotifications(
      admin,
      companyId,
      taskId,
    );

    expect(fixture.query).toHaveBeenCalledWith(
      expect.stringContaining("n.state = 'QUEUED'"),
      [companyId, taskId, admin.id, true],
    );
    const [sql] = fixture.query.mock.calls[0];
    expect(sql).toContain("t.origin = 'WHATSAPP'");
    expect(sql).toContain('t.created_by_user_id = $3');
    expect(sql).toContain(
      'a.assigned_by_user_id = $3 AND a.unassigned_at IS NULL',
    );
    expect(sql).toContain(
      "n.outbound_intent_key = 'employee-assignment:' || a.id::text",
    );
    expect(sql).toContain(
      "n.outbound_intent_key = 'supervisor-assignment:' || a.id::text",
    );
    expect(sql).not.toContain("'SENDING'");
    expect(fixture.dispatchEmployee).toHaveBeenCalledWith(admin, companyId, [
      uuid(50),
    ]);
    expect(fixture.dispatchSupervisor).toHaveBeenCalledWith(admin, companyId, [
      uuid(51),
    ]);
    expect(fixture.enqueue).not.toHaveBeenCalled();
  });

  it('lets Supervisors resume Employee intents only', async () => {
    const supervisor: Actor = { ...admin, id: uuid(52), role: 'SUPERVISOR' };
    const fixture = replayFixture([
      { id: uuid(50), recipientRole: 'EMPLOYEE' },
    ]);
    await fixture.tasks.resumeWhatsAppAssignmentNotifications(
      supervisor,
      companyId,
      taskId,
    );

    expect(fixture.query).toHaveBeenCalledWith(expect.any(String), [
      companyId,
      taskId,
      supervisor.id,
      false,
    ]);
    expect(fixture.dispatchEmployee).toHaveBeenCalledWith(
      supervisor,
      companyId,
      [uuid(50)],
    );
    expect(fixture.dispatchSupervisor).not.toHaveBeenCalled();
  });

  it('sends nothing when the task has no pending assignment intent', async () => {
    const fixture = replayFixture([]);
    await fixture.tasks.resumeWhatsAppAssignmentNotifications(
      admin,
      companyId,
      taskId,
    );
    expect(fixture.dispatchEmployee).not.toHaveBeenCalled();
    expect(fixture.dispatchSupervisor).not.toHaveBeenCalled();
    expect(fixture.enqueue).not.toHaveBeenCalled();
  });
});

describe('Admin Web assignment notifications', () => {
  it('uses the approved Employee template and a direct Supervisor list for a mixed assignment', async () => {
    const environment = process.env;
    process.env = {
      NODE_ENV: 'production',
      WHATSAPP_PHONE_NUMBER_ID: channel,
      WHATSAPP_GRAPH_API_TOKEN: 'fixture-token',
      WHATSAPP_GRAPH_API_VERSION: 'v24.0',
    };
    const graph = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async () =>
          new Response(JSON.stringify({ messages: [{ id: 'wamid.fixture' }] })),
      );
    try {
      const { controller } = fixture({ meta: new MetaWhatsappClient() });
      await controller.create(session, companyId, {
        ...draft,
        assignedEmployeeIds: [employeeId, supervisorId],
      });

      expect(
        graph.mock.calls.map(([, request]) =>
          JSON.parse(String(request?.body)),
        ),
      ).toEqual([
        {
          messaging_product: 'whatsapp',
          to: supervisorPhone.slice(1),
          type: 'interactive',
          interactive: {
            type: 'list',
            body: {
              text: '*NEW TASK*\n*Task: Check stock*\nAssigned by: Dispatch Admin\nDue date: 10-12-2026',
            },
            action: {
              button: 'Forward to Employee',
              sections: [
                {
                  title: 'Employees',
                  rows: [
                    {
                      id: expect.stringMatching(/^st_/),
                      title: 'Forward Candidate',
                      description: 'Employee 1',
                    },
                  ],
                },
              ],
            },
          },
        },
        {
          messaging_product: 'whatsapp',
          to: employeePhone.slice(1),
          type: 'template',
          template: {
            name: 'new_task_assigned',
            language: { code: 'en' },
            components: [
              {
                type: 'body',
                parameters: [
                  'Fixture Employee',
                  'Dispatch Admin',
                  'Check stock',
                  '10-12-2026',
                ].map((value) => ({ type: 'text', text: value })),
              },
            ],
          },
        },
      ]);
    } finally {
      graph.mockRestore();
      process.env = environment;
    }
  });

  it('enqueues the new Supervisor assignment and dispatches only after commit', async () => {
    const {
      controller,
      enqueue,
      dispatch,
      committedIntents,
      notificationOrder,
    } = fixture();

    await expect(controller.create(session, companyId, draft)).resolves.toEqual(
      {
        id: uuid(100),
      },
    );

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][3]).toEqual([uuid(200)]);
    expect(committedIntents).toEqual([`intent:${uuid(200)}`]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(notificationOrder).toEqual(['enqueue', 'commit', 'dispatch']);
  });

  it('uses the assignment identity for every item in batch creation', async () => {
    const { controller, enqueue, dispatch, committedIntents } = fixture();

    await expect(
      controller.create(session, companyId, {
        items: [draft, { ...draft, title: 'Check second shelf' }],
      }),
    ).resolves.toEqual({ ids: [uuid(100), uuid(101)] });

    expect(enqueue.mock.calls.flatMap((call) => call[3])).toEqual([
      uuid(200),
      uuid(201),
    ]);
    expect(committedIntents).toEqual([
      `intent:${uuid(200)}`,
      `intent:${uuid(201)}`,
    ]);
    expect(dispatch.mock.calls.flatMap((call) => call[2])).toEqual(
      committedIntents,
    );
  });

  it('enqueues only a newly added Supervisor during edits and repeated requests', async () => {
    const { controller, enqueue, dispatch, committedIntents } = fixture();
    const existingRoster = { ...draft, assignedEmployeeIds: [employeeId] };
    const expandedRoster = {
      ...draft,
      assignedEmployeeIds: [employeeId, supervisorId],
    };

    await controller.update(session, companyId, taskId, existingRoster);
    expect(enqueue).not.toHaveBeenCalled();

    await expect(
      controller.update(session, companyId, taskId, expandedRoster),
    ).resolves.toEqual({ id: taskId });
    await controller.update(session, companyId, taskId, expandedRoster);
    await controller.update(session, companyId, taskId, {
      ...expandedRoster,
      title: 'Updated title only',
    });

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][3]).toEqual([uuid(200)]);
    expect(committedIntents).toEqual([`intent:${uuid(200)}`]);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('uses a fresh intent when a removed Supervisor is assigned again', async () => {
    const { controller, enqueue, committedIntents } = fixture();
    const withoutSupervisor = { ...draft, assignedEmployeeIds: [employeeId] };
    const withSupervisor = {
      ...draft,
      assignedEmployeeIds: [employeeId, supervisorId],
    };

    await controller.update(session, companyId, taskId, withSupervisor);
    await controller.update(session, companyId, taskId, withoutSupervisor);
    await controller.update(session, companyId, taskId, withSupervisor);

    expect(enqueue.mock.calls.flatMap((call) => call[3])).toEqual([
      uuid(200),
      uuid(201),
    ]);
    expect(committedIntents).toEqual([
      `intent:${uuid(200)}`,
      `intent:${uuid(201)}`,
    ]);
  });

  it('rolls back a staged intent when the assignment transaction cannot commit', async () => {
    const { controller, enqueue, dispatch, committedIntents } = fixture({
      failCommit: true,
    });

    await expect(controller.create(session, companyId, draft)).rejects.toThrow(
      'Fixture commit failed',
    );

    expect(enqueue.mock.calls[0][3]).toEqual([uuid(200)]);
    expect(committedIntents).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('skips dispatch when no newly inserted assignment qualifies for a notification', async () => {
    const { controller, enqueue, dispatch, committedIntents } = fixture();
    enqueue.mockResolvedValueOnce([]);

    await expect(controller.create(session, companyId, draft)).resolves.toEqual(
      {
        id: uuid(100),
      },
    );

    expect(enqueue.mock.calls[0][3]).toEqual([uuid(200)]);
    expect(dispatch).not.toHaveBeenCalled();
    expect(committedIntents).toEqual([]);
  });

  it('preserves cross-company access and department placement validation', async () => {
    const { controller, enqueue, dispatch, committedIntents } = fixture();

    await expect(controller.create(session, uuid(99), draft)).rejects.toThrow(
      'Select a company you manage or belong to.',
    );
    await expect(
      controller.create(session, companyId, {
        ...draft,
        assignedEmployeeIds: [uuid(97)],
      }),
    ).rejects.toThrow('Choose assignees assigned to this department.');
    await expect(
      controller.update(session, companyId, taskId, {
        ...draft,
        departmentId: uuid(98),
      }),
    ).rejects.toThrow('Choose an active department in this company.');

    expect(enqueue).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(committedIntents).toEqual([]);
  });
});

describe('direct Admin Web Employee assignment intents', () => {
  const employeeDraft = { ...draft, assignedEmployeeIds: [employeeId] };

  it.each([false, true])(
    'creates intents for new Employee assignments (batch %s) and dispatches after commit',
    async (batch) => {
      const { controller, enqueue, dispatch, notificationOrder } = fixture({
        useEmployeeNotifier: true,
      });
      await controller.create(
        session,
        companyId,
        batch ? { items: [employeeDraft, employeeDraft] } : employeeDraft,
      );
      const expectedIds = batch ? [uuid(200), uuid(201)] : [uuid(200)];

      expect(enqueue.mock.calls.flatMap((call) => call[3])).toEqual(
        expectedIds,
      );
      expect(enqueue.mock.calls[0][2]).toMatchObject({
        display_name: 'Dispatch Admin',
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0][2]).toEqual(
        expectedIds.map((id) => `intent:${id}`),
      );
      expect(notificationOrder).toEqual([
        ...expectedIds.map(() => 'enqueue'),
        'commit',
        'dispatch',
      ]);
    },
  );

  it('queues a newly assigned Employee during an edit and skips retained and unrelated edits', async () => {
    const { controller, enqueue, dispatch, committedIntents } = fixture({
      useEmployeeNotifier: true,
    });
    const updatedRoster = {
      ...draft,
      assignedEmployeeIds: [supervisorId, employeeId],
    };
    await controller.update(session, companyId, taskId, {
      ...draft,
      title: 'Renamed',
    });
    await controller.update(session, companyId, taskId, updatedRoster);
    await controller.update(session, companyId, taskId, updatedRoster);

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][3]).toEqual([uuid(200)]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(committedIntents).toEqual([`intent:${uuid(200)}`]);
  });

  it('leaves no committed intent and never dispatches if the assignment rolls back', async () => {
    const { controller, enqueue, dispatch, committedIntents } = fixture({
      useEmployeeNotifier: true,
      failCommit: true,
    });
    await expect(
      controller.create(session, companyId, employeeDraft),
    ).rejects.toThrow('Fixture commit failed');

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(committedIntents).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
