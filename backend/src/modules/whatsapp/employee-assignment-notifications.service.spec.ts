import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CoreService, type Actor } from '../core/core.service';
import * as rescheduleVisibility from '../task/task-reschedule-visibility';
import { EmployeeAssignmentNotifications } from './employee-assignment-notifications.service';
import type { EmployeeAssignmentTemplate } from './employee-assignment-template';
import { MetaWhatsappClient, type SendResult } from './meta-whatsapp.client';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const companyId = '00000000-0000-4000-8000-000000000001';
const assignmentId = '00000000-0000-4000-8000-000000000002';
const intentId = '00000000-0000-4000-8000-000000000003';
const departmentId = '00000000-0000-4000-8000-000000000006';
const channel = '123456789';
const employeePhone = '+919000000002';
const employeeName = 'Maya Singh';
const admin: Actor = {
  id: '00000000-0000-4000-8000-000000000004',
  role: 'ADMIN',
  display_name: 'Ravi Shah',
  email: 'admin@example.test',
  auth_version: 1,
};
const supervisor: Actor = {
  id: '00000000-0000-4000-8000-000000000007',
  role: 'SUPERVISOR',
  display_name: 'Meera Rao',
  email: 'supervisor@example.test',
  auth_version: 1,
};

const template: EmployeeAssignmentTemplate = {
  phoneNumberId: channel,
  name: 'new_task_assigned',
  language: 'en',
  body: ['employeeName', 'assignedBy', 'title', 'dueDate'],
};

function managerFixture() {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>();
  return { query, manager: { query } as unknown as EntityManager };
}

function queuedNotification(actor = admin) {
  return {
    state: 'QUEUED',
    leaseExpired: false,
    storedChannel: channel,
    peerNumber: employeePhone,
    employeeName,
    departmentId,
    title: 'Check dispatch stock',
    assignedBy: actor.display_name,
    dueDate: '05-12-2026',
    recipientEligible: true,
  };
}

describe('Employee assignment notification ledger', () => {
  const originalEnvironment = process.env;
  let service: EmployeeAssignmentNotifications;
  let claim: ReturnType<typeof managerFixture>;
  let send: jest.SpyInstance;
  let inTransaction: boolean;

  beforeEach(() => {
    jest
      .spyOn(rescheduleVisibility, 'reschedulesAvailable')
      .mockResolvedValue(true);
    process.env = {
      ...originalEnvironment,
      WHATSAPP_PHONE_NUMBER_ID: channel,
      TMS_DISABLE_WHATSAPP: 'false',
    };
    delete process.env.WHATSAPP_EMPLOYEE_ASSIGNMENT_OPT_INS;
    delete process.env.WHATSAPP_EMPLOYEE_ASSIGNMENT_TEMPLATE_CONTRACT;
    delete process.env.WHATSAPP_TEAM_USER_IDS;
    inTransaction = false;
    claim = managerFixture();
    const core = new CoreService();
    jest
      .spyOn(core, 'scoped')
      .mockImplementation(async (actor, requested, _, operation) => {
        inTransaction = true;
        try {
          return await operation(claim.manager, {
            companyId: requested,
            companyName: 'Fixture company',
            employeeId: null,
            supervisorDepartmentIds:
              actor.role === 'SUPERVISOR' ? [departmentId] : undefined,
          });
        } finally {
          inTransaction = false;
        }
      });
    const meta = new MetaWhatsappClient();
    send = jest
      .spyOn(meta, 'sendEmployeeAssignment')
      .mockImplementation(async () => {
        expect(inTransaction).toBe(false);
        return { state: 'SUBMITTED', messageId: 'wamid.employee' };
      });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    service = new EmployeeAssignmentNotifications(core, meta);
  });

  afterEach(() => {
    process.env = originalEnvironment;
    jest.restoreAllMocks();
  });

  it.each([admin, supervisor])(
    'links an intent to the assignment and assigning $role',
    async (actor) => {
      const { query, manager } = managerFixture();
      query
        .mockResolvedValueOnce([{ id: intentId, missingPhone: false }])
        .mockResolvedValueOnce([]);

      await expect(
        service.enqueue(manager, companyId, actor, [assignmentId]),
      ).resolves.toEqual([intentId]);
      await expect(
        service.enqueue(manager, companyId, actor, [assignmentId]),
      ).resolves.toEqual([]);

      const [statement, parameters] = query.mock.calls[0];
      expect(statement).toContain("'employee-assignment:' || assignment_id");
      expect(statement).toContain("m.role = 'EMPLOYEE' OR m.role IS NULL");
      expect(statement).toContain('a.assigned_by_user_id = $3');
      expect(statement).toContain('a.company_id = $1');
      expect(statement).toContain('hold_request.assignment_id = a.id');
      expect(statement).toContain('COALESCE(a.rescheduled_due_at, t.due_at)');
      expect(statement).toContain(
        "ON CONFLICT (company_id, outbound_intent_key) WHERE direction = 'OUTBOUND' DO NOTHING",
      );
      expect(parameters).toEqual([
        companyId,
        [assignmentId],
        actor.id,
        actor.display_name,
        channel,
        null,
      ]);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('snapshots the forwarding Supervisor’s scoped display name for shared accounts', async () => {
    const { query, manager } = managerFixture();
    query.mockResolvedValueOnce([{ id: intentId }]);
    await expect(
      service.enqueue(
        manager,
        companyId,
        supervisor,
        [assignmentId],
        'Meera Rao, Warehouse',
      ),
    ).resolves.toEqual([intentId]);
    expect(query.mock.calls[0][1]?.[3]).toBe('Meera Rao, Warehouse');
  });

  it('logs a missing number without fabricating an outbound peer', async () => {
    const { query, manager } = managerFixture();
    query.mockResolvedValueOnce([
      { id: null, missingPhoneAssignmentId: assignmentId },
    ]);

    await expect(
      service.enqueue(manager, companyId, admin, [assignmentId]),
    ).resolves.toEqual([]);
    expect(query.mock.calls[0][0]).toContain(
      'FROM assignments WHERE peer_number IS NOT NULL',
    );
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId,
        assignmentIds: [assignmentId],
        code: 'WHATSAPP_NUMBER_MISSING',
      }),
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('ignores stale template contract configuration when enqueuing', async () => {
    process.env.WHATSAPP_EMPLOYEE_ASSIGNMENT_TEMPLATE_CONTRACT = 'invalid json';
    const { query, manager } = managerFixture();
    query.mockResolvedValueOnce([{ id: intentId, missingPhone: false }]);

    await expect(
      service.enqueue(manager, companyId, admin, [assignmentId]),
    ).resolves.toEqual([intentId]);

    expect(query.mock.calls[0][0]).toContain("'OUTBOUND', 'REPLY', 'QUEUED'");
    expect(query.mock.calls[0][1]?.[5]).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([undefined, 'invalid-sender-id'])(
    'marks channel %j as unconfigured in the durable queue without dispatching',
    async (configuredChannel) => {
      if (configuredChannel === undefined)
        delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      else process.env.WHATSAPP_PHONE_NUMBER_ID = configuredChannel;
      const { query, manager } = managerFixture();
      query.mockResolvedValueOnce([{ id: intentId, missingPhone: false }]);
      claim.query
        .mockResolvedValueOnce([queuedNotification()])
        .mockResolvedValue([]);

      await service.enqueue(manager, companyId, admin, [assignmentId]);
      await service.dispatch(admin, companyId, [intentId]);

      expect(query.mock.calls[0][1]?.slice(-2)).toEqual([
        'unconfigured',
        'WHATSAPP_CHANNEL_UNCONFIGURED',
      ]);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('honors delivery disabled even with a configured channel and eligible recipient', async () => {
    process.env.TMS_DISABLE_WHATSAPP = 'true';
    const { query, manager } = managerFixture();
    query.mockResolvedValueOnce([{ id: intentId, missingPhone: false }]);
    claim.query
      .mockResolvedValueOnce([queuedNotification()])
      .mockResolvedValue([]);

    await service.enqueue(manager, companyId, admin, [assignmentId]);
    await service.dispatch(admin, companyId, [intentId]);

    expect(query.mock.calls[0][1]?.slice(-2)).toEqual([
      channel,
      'DELIVERY_DISABLED',
    ]);
    expect(claim.query).toHaveBeenCalledWith(
      expect.stringContaining("state = 'QUEUED'"),
      [companyId, intentId, 'DELIVERY_DISABLED'],
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('rechecks recipient eligibility and keeps pending intents bound to their channel', async () => {
    claim.query
      .mockResolvedValueOnce([
        { ...queuedNotification(), recipientEligible: false },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { ...queuedNotification(), storedChannel: '987654321' },
      ])
      .mockResolvedValueOnce([]);

    await service.dispatch(admin, companyId, [intentId]);
    await service.dispatch(admin, companyId, [intentId]);

    const [statement] = claim.query.mock.calls[0];
    expect(statement).toContain('a.unassigned_at IS NULL');
    expect(statement).toContain('hold_request.assignment_id = a.id');
    expect(statement).toContain('a.rescheduled_due_at');
    expect(statement).toContain('t.department_id');
    expect(statement).toContain('e.whatsapp_number = n.peer_number');
    expect(statement).toContain('a.assigned_by_user_id = $3');
    expect(claim.query.mock.calls[1][1]?.[2]).toBe(
      'EMPLOYEE_RECIPIENT_INELIGIBLE',
    );
    expect(claim.query.mock.calls[3][1]?.[2]).toBe('WHATSAPP_CHANNEL_CHANGED');
    expect(send).not.toHaveBeenCalled();
  });

  it.each([admin, supervisor])(
    'uses the assigned Employee’s registered number for a queued $role notification without an outbound allowlist',
    async (actor) => {
      if (actor.role === 'SUPERVISOR') {
        process.env.WHATSAPP_TEAM_USER_IDS = actor.id;
      }
      claim.query
        .mockResolvedValueOnce([
          {
            ...queuedNotification(actor),
            employeeName: ' Maya\tSingh ',
            whatsappVerified: false,
            lastErrorCode: 'EMPLOYEE_OPT_IN_UNVERIFIED',
          },
        ])
        .mockResolvedValue([]);

      await service.dispatch(actor, companyId, [intentId]);
      await service.dispatch(actor, companyId, [intentId]);

      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(employeePhone, template, {
        employeeName,
        title: 'Check dispatch stock',
        assignedBy: actor.display_name,
        dueDate: '05-12-2026',
      });
      const [statement, parameters] = claim.query.mock.calls[0];
      expect(parameters).toEqual([companyId, intentId, actor.id]);
      expect(statement).toContain('FOR UPDATE OF n');
      expect(statement).toContain(
        'COALESCE(a.rescheduled_due_at, t.due_at) AT TIME ZONE c.timezone',
      );
      expect(statement).not.toContain("n.content->>'dueDate'");
      expect(statement).toContain('e.name AS "employeeName"');
      expect(statement).toContain(
        'e.company_id = a.company_id AND e.id = a.employee_id',
      );
      expect(statement).toContain(
        'm.company_id = e.company_id AND m.employee_id = e.id',
      );
      expect(statement).toContain('u.id = m.user_id AND u.role = m.role');
      expect(statement).toContain(
        "e.is_active AND m.role = 'EMPLOYEE' AND m.is_active AND u.is_active",
      );
      expect(statement).toContain('company_roster.department_id = d.id');
      expect(statement).toContain('e.whatsapp_number = n.peer_number');
      expect(statement).not.toMatch(
        /whatsapp_verified_at|24 hours|provider_occurred_at|n\.content->>'employeeName'/,
      );
      expect(claim.query.mock.calls[1][0]).toContain('last_error_code = NULL');
      const leaseToken = claim.query.mock.calls[1][1]?.[3];
      expect(claim.query).toHaveBeenCalledWith(
        expect.stringContaining("state = 'SENDING' AND lease_token"),
        [companyId, intentId, leaseToken, 'SUBMITTED', 'wamid.employee', null],
      );
    },
  );

  it('sends a non-empty fourth template parameter for a nullable deadline', async () => {
    process.env.NODE_ENV = 'development';
    process.env.WHATSAPP_GRAPH_API_VERSION = 'v25.0';
    process.env.WHATSAPP_GRAPH_API_TOKEN = 'fixture-token';
    delete process.env.JEST_WORKER_ID;
    delete process.env.TMS_ISOLATED_TEST;
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ messages: [{ id: 'wamid.employee' }] })),
      );
    send.mockImplementationOnce(
      (...args: Parameters<MetaWhatsappClient['sendEmployeeAssignment']>) => {
        expect(inTransaction).toBe(false);
        return new MetaWhatsappClient().sendEmployeeAssignment(...args);
      },
    );
    claim.query
      .mockResolvedValueOnce([{ ...queuedNotification(), dueDate: null }])
      .mockResolvedValue([]);

    await service.dispatch(admin, companyId, [intentId]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).template,
    ).toEqual({
      name: 'new_task_assigned',
      language: { code: 'en' },
      components: [
        {
          type: 'body',
          parameters: [
            employeeName,
            admin.display_name,
            'Check dispatch stock',
            'No due date',
          ].map((text) => ({ type: 'text', text })),
        },
      ],
    });
  });

  it.each([null, '', ' \t\u007f '])(
    'defers intents when the Employee name is %j',
    async (name) => {
      claim.query
        .mockResolvedValueOnce([
          { ...queuedNotification(), employeeName: name },
        ])
        .mockResolvedValue([]);

      await service.dispatch(admin, companyId, [intentId]);

      expect(claim.query).toHaveBeenCalledWith(
        expect.stringContaining("state = 'QUEUED'"),
        [companyId, intentId, 'EMPLOYEE_NAME_MISSING'],
      );
      expect(claim.query).toHaveBeenCalledTimes(2);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('leaves a live lease untouched and marks an expired lease uncertain without resending', async () => {
    claim.query
      .mockResolvedValueOnce([
        { ...queuedNotification(), state: 'SENDING', leaseExpired: false },
      ])
      .mockResolvedValueOnce([
        { ...queuedNotification(), state: 'SENDING', leaseExpired: true },
      ])
      .mockResolvedValueOnce([]);

    await service.dispatch(admin, companyId, [intentId]);
    await service.dispatch(admin, companyId, [intentId]);

    expect(send).not.toHaveBeenCalled();
    expect(claim.query).toHaveBeenCalledTimes(3);
    expect(claim.query.mock.calls[2][0]).toContain(
      "state = 'UNCERTAIN', last_error_code = 'SEND_LEASE_EXPIRED'",
    );
  });

  it('never sends a second request while another dispatch holds the lease', async () => {
    claim.query
      .mockResolvedValueOnce([queuedNotification()])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...queuedNotification(), state: 'SENDING' }])
      .mockResolvedValueOnce([]);
    let finish!: (result: SendResult) => void;
    const pendingSend = new Promise<SendResult>((resolve) => {
      finish = resolve;
    });
    let started!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      started = resolve;
    });
    send.mockImplementationOnce(() => {
      expect(inTransaction).toBe(false);
      started();
      return pendingSend;
    });

    const first = service.dispatch(admin, companyId, [intentId]);
    await inFlight;
    await service.dispatch(admin, companyId, [intentId]);
    finish({ state: 'SUBMITTED', messageId: 'wamid.employee' });
    await first;

    expect(send).toHaveBeenCalledTimes(1);
    expect(claim.query).toHaveBeenCalledTimes(4);
  });

  it.each<[SendResult, string]>([
    [{ state: 'FAILED', code: 'META_132001' }, 'FAILED'],
    [{ state: 'UNCERTAIN', code: 'META_TRANSPORT_ERROR' }, 'UNCERTAIN'],
    [{ state: 'FAILED', code: 'GRAPH_NOT_CONFIGURED' }, 'QUEUED'],
  ])('persists the outcome of %j as %s', async (result, state) => {
    if (result.state === 'SUBMITTED')
      throw new Error('Expected unsuccessful response');
    claim.query
      .mockResolvedValueOnce([queuedNotification()])
      .mockResolvedValue([]);
    send.mockResolvedValueOnce(result);

    await service.dispatch(admin, companyId, [intentId]);

    const leaseToken = claim.query.mock.calls[1][1]?.[3];
    expect(claim.query.mock.calls[2][1]).toEqual([
      companyId,
      intentId,
      leaseToken,
      state,
      null,
      result.code,
    ]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
