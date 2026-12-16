import type { EntityManager } from 'typeorm';
import { CoreService, type Actor } from '../core/core.service';
import * as rescheduleVisibility from '../task/task-reschedule-visibility';
import { MetaWhatsappClient, type SendResult } from './meta-whatsapp.client';
import { SupervisorAssignmentNotifications } from './supervisor-assignment-notifications.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const companyId = '00000000-0000-4000-8000-000000000001';
const assignmentId = '00000000-0000-4000-8000-000000000002';
const intentId = '00000000-0000-4000-8000-000000000003';
const admin: Actor = {
  id: '00000000-0000-4000-8000-000000000004',
  role: 'ADMIN',
  display_name: 'Ravi Shah',
  email: 'admin@example.test',
  auth_version: 1,
};
const channel = '123456789';
const supervisor = '+919000000001';
const supervisorActor: Actor = {
  ...admin,
  id: '00000000-0000-4000-8000-000000000005',
  role: 'SUPERVISOR',
};
const supervisorEmployeeId = '00000000-0000-4000-8000-000000000006';
const evidenceId = '00000000-0000-4000-8000-000000000007';
const departmentId = '00000000-0000-4000-8000-000000000008';
const taskId = '00000000-0000-4000-8000-000000000009';
const candidate = (index: number) => ({
  employeeId: `00000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`,
  name: `Candidate ${index + 1}`,
});

function managerFixture() {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>();
  const manager = { query } as unknown as EntityManager;
  return { query, manager };
}

describe('Supervisor assignment notifications', () => {
  const environment = process.env;
  let service: SupervisorAssignmentNotifications;
  let claim: ReturnType<typeof managerFixture>;
  let send: jest.SpyInstance;
  let sendText: jest.SpyInstance;

  beforeEach(() => {
    jest
      .spyOn(rescheduleVisibility, 'reschedulesAvailable')
      .mockResolvedValue(true);
    process.env = {
      ...environment,
      WHATSAPP_PHONE_NUMBER_ID: channel,
      WHATSAPP_GRAPH_API_VERSION: 'v25.0',
      WHATSAPP_GRAPH_API_TOKEN: 'fixture-token',
      TMS_DISABLE_WHATSAPP: 'false',
    };
    jest.useFakeTimers().setSystemTime(new Date('2026-12-04T12:00:00Z'));
    claim = managerFixture();
    const core = new CoreService();
    jest
      .spyOn(core, 'scoped')
      .mockImplementation(
        async (actor, requestedCompany, _ownerOnly, operation) =>
          operation(claim.manager, {
            companyId: requestedCompany,
            companyName: 'Fixture company',
            employeeId:
              actor.role === 'SUPERVISOR' ? supervisorEmployeeId : null,
          }),
      );
    const meta = new MetaWhatsappClient();
    send = jest.spyOn(meta, 'sendInteractive').mockResolvedValue({
      state: 'SUBMITTED',
      messageId: 'wamid.supervisor',
    });
    sendText = jest.spyOn(meta, 'sendText').mockResolvedValue({
      state: 'SUBMITTED',
      messageId: 'wamid.supervisor',
    });
    service = new SupervisorAssignmentNotifications(core, meta);
  });

  afterEach(() => {
    process.env = environment;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const recipient = () => ({
    peerNumber: supervisor,
    taskId,
    departmentId,
    supervisorId: supervisorActor.id,
    authVersion: supervisorActor.auth_version,
    title: 'Check dispatch stock',
    assignedBy: admin.display_name,
    dueDate: '05-12-2026',
    windowExpiresAt: new Date('2026-12-04T13:00:00Z'),
  });

  it('queues a company-scoped intent keyed by the actual assignment', async () => {
    const { query, manager } = managerFixture();
    query.mockResolvedValueOnce([{ id: intentId }]).mockResolvedValueOnce([]);

    await expect(
      service.enqueue(manager, companyId, admin, [assignmentId]),
    ).resolves.toEqual([intentId]);
    await expect(
      service.enqueue(manager, companyId, admin, [assignmentId]),
    ).resolves.toEqual([]);

    const [statement, parameters] = query.mock.calls[0];
    expect(statement).toContain('INSERT INTO public.whatsapp_messages');
    expect(statement).toMatch(/assignment_id/);
    expect(statement).toContain("'supervisor-assignment:' || a.id");
    expect(statement).toMatch(
      /ON CONFLICT\s*\(company_id, outbound_intent_key\)/i,
    );
    expect(statement).toMatch(/WHERE direction = 'OUTBOUND'/i);
    expect(statement).toContain("'QUEUED'");
    expect(parameters).toEqual([
      companyId,
      [assignmentId],
      admin.id,
      admin.display_name,
      channel,
      'RECIPIENT_WINDOW_UNCONFIRMED',
    ]);
    expect(query.mock.calls[1]).toEqual(query.mock.calls[0]);
    expect(send).not.toHaveBeenCalled();
  });

  it('filters inactive and out-of-scope recipients before creating intents', async () => {
    const { query, manager } = managerFixture();
    query.mockResolvedValueOnce([]);

    await expect(
      service.enqueue(manager, companyId, admin, [assignmentId]),
    ).resolves.toEqual([]);

    const [statement] = query.mock.calls[0];
    expect(statement).toMatch(/'SUPERVISOR'/);
    expect(statement).toMatch(/\bcompany_id\s*=\s*\$1/);
    expect(statement.match(/\bis_active\b/g)?.length).toBeGreaterThanOrEqual(3);
    expect(statement).toContain('public.supervisor_departments');
    expect(statement).toMatch(/department_id\s*=/);
    expect(send).not.toHaveBeenCalled();
  });

  it('leaves a durable intent when the provider channel is not configured', async () => {
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    const { query, manager } = managerFixture();
    query.mockResolvedValueOnce([{ id: intentId }]);

    await expect(
      service.enqueue(manager, companyId, admin, [assignmentId]),
    ).resolves.toEqual([intentId]);
    await service.dispatch(admin, companyId, [intentId]);

    const [statement, parameters] = query.mock.calls[0];
    expect(statement).toContain("'QUEUED'");
    expect(parameters.slice(4)).toEqual([
      'unconfigured',
      'WHATSAPP_CHANNEL_UNCONFIGURED',
    ]);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps an intent pending when no signed inbound proof matches', async () => {
    claim.query.mockResolvedValue([]);

    await service.dispatch(admin, companyId, [intentId]);

    const [statement, parameters] = claim.query.mock.calls[0];
    expect(statement).toContain("'INBOUND'");
    expect(statement).toContain("'INBOUND_MESSAGE'");
    expect(statement).toContain('provider_occurred_at');
    expect(statement).toContain('provider_channel_id');
    expect(statement).toContain('peer_number');
    expect(statement).toContain(
      "msg.content->>'purpose' = 'SUPERVISOR_SERVICE_WINDOW'",
    );
    expect(statement).toContain(
      "msg.content->>'supervisorUserId' = u.id::text",
    );
    expect(statement).toContain(
      'msg.company_id = a.company_id AND msg.employee_id = e.id',
    );
    expect(statement).toContain('msg.owner_user_id IS NULL');
    expect(statement).toContain("msg.kind = 'INBOUND_ACTION'");
    expect(statement).toContain(
      "'SUPERVISOR_TASK_ACTION', 'SUPERVISOR_TASK_ACKNOWLEDGED'",
    );
    expect(statement).toContain(
      "msg.kind = 'INBOUND_MESSAGE' AND msg.content->>'purpose' = 'TASK_SHORTCUT_COMMAND'",
    );
    expect(statement).toContain(
      "msg.kind = 'INBOUND_ACTION' AND msg.content->>'purpose' = 'TASK_SHORTCUT_ACTION'",
    );
    expect(statement).toContain(
      "msg.kind IN ('INBOUND_MESSAGE', 'INBOUND_ACTION') AND msg.content->>'purpose' = 'TASK_SHORTCUT_REJECTION'",
    );
    expect(statement).toContain("original.origin = 'WHATSAPP'");
    expect(statement).toContain(
      'COALESCE(a.rescheduled_due_at, t.due_at) AT TIME ZONE c.timezone',
    );
    expect(statement).toContain('hold_request.assignment_id = a.id');
    expect(statement).not.toContain("n.content->>'dueDate'");
    expect(statement).toContain('original.origin_message_id = msg.id');
    expect(statement).toContain('original.created_by_user_id = u.id');
    expect(statement).toContain('msg.provider_channel_id = $3');
    expect(statement).toContain('msg.peer_number = n.peer_number');
    expect(statement).toContain(
      'msg.provider_occurred_at <= clock_timestamp()',
    );
    expect(statement).toContain(
      "msg.provider_occurred_at > clock_timestamp() - interval '24 hours'",
    );
    expect(statement).toContain(
      "n.last_error_code IS DISTINCT FROM 'META_131047'",
    );
    expect(statement).toContain('msg.provider_occurred_at > (');
    expect(statement).toContain('previous.id = n.related_message_id');
    expect(parameters.slice(0, 3)).toEqual([companyId, intentId, channel]);
    expect(send).not.toHaveBeenCalled();
  });

  it('retries only queued window-deferred intents bound to the authenticated Supervisor and exact inbound evidence', async () => {
    claim.query
      .mockResolvedValueOnce([{ id: intentId }])
      .mockResolvedValueOnce([recipient()])
      .mockResolvedValueOnce([candidate(0)])
      .mockResolvedValueOnce([]);

    await service.retryWindowDeferred(supervisorActor, companyId, evidenceId);

    const [
      [discovery, discoveryParameters],
      [leaseClaim, leaseParameters],
      [candidateQuery],
      [outcome],
    ] = claim.query.mock.calls;
    expect(discovery).toContain(
      'msg.company_id = a.company_id AND msg.id = $2',
    );
    expect(discovery).toContain('n.peer_number = e.whatsapp_number');
    expect(discovery).toContain('msg.peer_number = n.peer_number');
    expect(discovery).toContain('msg.provider_channel_id = $3');
    expect(discovery).toContain('msg.employee_id = e.id');
    expect(discovery).toContain('u.id = $4 AND e.id = $5');
    expect(discovery).toContain("n.state = 'QUEUED'");
    expect(discovery).toContain(
      "n.last_error_code IN ('RECIPIENT_WINDOW_UNCONFIRMED', 'META_131047')",
    );
    expect(discovery).toContain('msg.provider_occurred_at > (');
    expect(discovery).toContain('sd.department_id = t.department_id');
    expect(discovery).toContain('ORDER BY n.created_at, n.id LIMIT 20');
    expect(discoveryParameters).toEqual([
      companyId,
      evidenceId,
      channel,
      supervisorActor.id,
      supervisorEmployeeId,
    ]);
    expect(leaseClaim).toContain('u.id = $5 AND n.last_error_code IN');
    expect(leaseParameters).toEqual([
      companyId,
      intentId,
      channel,
      expect.any(String),
      supervisorActor.id,
    ]);
    expect(outcome).toContain("state = 'SENDING' AND lease_token = $3");
    expect(candidateQuery).toContain('public.employee_departments');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('requires an eligible scoped retry and does not allow a direct Supervisor dispatch by intent ID', async () => {
    claim.query.mockResolvedValueOnce([]);

    await service.retryWindowDeferred(admin, companyId, evidenceId);
    await service.dispatch(supervisorActor, companyId, [intentId]);
    expect(claim.query).not.toHaveBeenCalled();

    await service.retryWindowDeferred(supervisorActor, companyId, evidenceId);
    expect(claim.query).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('uses one lease when concurrent retries find the same existing intent', async () => {
    let claimed = false;
    claim.query.mockImplementation(async (sql) => {
      if (sql.startsWith('SELECT n.id')) return [{ id: intentId }];
      if (sql.startsWith('SELECT e.id AS')) return [candidate(0)];
      if (!sql.startsWith('WITH eligible AS') || claimed) return [];
      claimed = true;
      return [recipient()];
    });

    await Promise.all([
      service.retryWindowDeferred(supervisorActor, companyId, evidenceId),
      service.retryWindowDeferred(supervisorActor, companyId, evidenceId),
    ]);

    expect(send).toHaveBeenCalledTimes(1);
    const claims = claim.query.mock.calls.filter(([sql]) =>
      sql.startsWith('WITH eligible AS'),
    );
    expect(claims).toHaveLength(2);
    expect(claims[0][0]).toMatch(
      /n.state = 'QUEUED'\s+AND n.attempt_count = eligible.attempt_count/,
    );
  });

  it('defers when the observed service window ends before dispatch', async () => {
    claim.query
      .mockResolvedValueOnce([{ ...recipient(), windowExpiresAt: new Date() }])
      .mockResolvedValue([]);

    await service.dispatch(admin, companyId, [intentId]);

    expect(send).not.toHaveBeenCalled();
    expect(claim.query).toHaveBeenCalledWith(
      expect.stringContaining('lease_token'),
      [
        companyId,
        intentId,
        claim.query.mock.calls[0][1][3],
        'QUEUED',
        null,
        'RECIPIENT_WINDOW_UNCONFIRMED',
        '{}',
      ],
    );
  });

  it('sends one list and binds its opaque rows to the submitted assignment intent', async () => {
    claim.query
      .mockResolvedValueOnce([recipient()])
      .mockResolvedValueOnce([candidate(0)])
      .mockResolvedValue([]);

    await service.dispatch(admin, companyId, [intentId]);
    await service.dispatch(admin, companyId, [intentId]);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(supervisor, {
      type: 'list',
      body: {
        text: '*NEW TASK*\n*Task: Check dispatch stock*\nAssigned by: Ravi Shah\nDue date: 05-12-2026',
      },
      action: {
        button: 'Forward to Employee',
        sections: [
          {
            title: 'Employees',
            rows: [
              {
                id: expect.stringMatching(/^st_/),
                title: 'Candidate 1',
                description: 'Employee 1',
              },
            ],
          },
        ],
      },
    });
    const [statement, parameters] = claim.query.mock.calls[0];
    expect(statement).toMatch(/state\s*=\s*'QUEUED'/);
    expect(statement).toMatch(/state\s*=\s*'SENDING'/);
    expect(statement).toContain('n.attempt_count = eligible.attempt_count');
    const rowId = send.mock.calls[0][1].action.sections[0].rows[0].id;
    expect(rowId).not.toContain(candidate(0).employeeId);
    expect(claim.query.mock.calls[1][1]).toEqual([
      companyId,
      departmentId,
      '',
      taskId,
      11,
      0,
    ]);
    const stored = claim.query.mock.calls[2][1][6];
    expect(JSON.parse(String(stored))).toEqual({
      departmentId,
      supervisorId: supervisorActor.id,
      authVersion: supervisorActor.auth_version,
      expiresAt: Date.now() + 15 * 60_000,
      offers: [{ id: rowId, employeeId: candidate(0).employeeId }],
    });
    expect(claim.query).toHaveBeenCalledWith(
      expect.stringContaining('lease_token'),
      [
        companyId,
        intentId,
        parameters[3],
        'SUBMITTED',
        'wamid.supervisor',
        null,
        stored,
      ],
    );
  });

  it('renders a nullable deadline in the existing Supervisor assignment list', async () => {
    claim.query
      .mockResolvedValueOnce([{ ...recipient(), dueDate: null }])
      .mockResolvedValueOnce([candidate(0)])
      .mockResolvedValue([]);

    await service.dispatch(admin, companyId, [intentId]);

    expect(send).toHaveBeenCalledWith(
      supervisor,
      expect.objectContaining({
        body: {
          text: '*NEW TASK*\n*Task: Check dispatch stock*\nAssigned by: Ravi Shah\nDue date: Not set',
        },
        action: expect.objectContaining({ button: 'Forward to Employee' }),
      }),
    );
  });

  it.each<[number, number, boolean]>([
    [10, 10, false],
    [11, 8, true],
  ])(
    'fits %i eligible employees into an initial page of %i employee rows',
    async (candidateCount, employeesShown, paginated) => {
      claim.query
        .mockResolvedValueOnce([recipient()])
        .mockResolvedValueOnce(
          Array.from({ length: candidateCount }, (_, index) =>
            candidate(index),
          ),
        )
        .mockResolvedValue([]);

      await service.dispatch(admin, companyId, [intentId]);

      const sections = send.mock.calls[0][1].action.sections;
      expect(sections[0].rows).toHaveLength(employeesShown);
      expect(sections).toHaveLength(paginated ? 2 : 1);
      if (paginated) {
        expect(sections[1].rows.map(({ title }) => title)).toEqual([
          'Next page',
        ]);
        const stored = JSON.parse(String(claim.query.mock.calls[2][1][6]));
        expect(stored.offers.at(-1)).toEqual({
          id: sections[1].rows[0].id,
          offset: 8,
        });
      }
    },
  );

  it('sends task details as plain text when there are no eligible employees', async () => {
    claim.query.mockResolvedValueOnce([recipient()]).mockResolvedValue([]);

    await service.dispatch(admin, companyId, [intentId]);

    expect(send).not.toHaveBeenCalled();
    expect(sendText).toHaveBeenCalledWith(
      supervisor,
      '*NEW TASK*\n*Task: Check dispatch stock*\nAssigned by: Ravi Shah\nDue date: 05-12-2026\n\nNo eligible employees are currently available for forwarding.',
    );
    expect(claim.query.mock.calls[2][1].slice(3)).toEqual([
      'SUBMITTED',
      'wamid.supervisor',
      null,
      '{}',
    ]);
  });

  it.each<{
    label: string;
    result: Exclude<SendResult, { state: 'SUBMITTED' }>;
    expectedState: string;
  }>([
    {
      label: 'definite rejection',
      result: { state: 'FAILED', code: 'META_190' },
      expectedState: 'FAILED',
    },
    {
      label: 'ambiguous timeout',
      result: { state: 'UNCERTAIN', code: 'META_TRANSPORT_ERROR' },
      expectedState: 'UNCERTAIN',
    },
    {
      label: 'provider rejection for a closed service window',
      result: { state: 'FAILED', code: 'META_131047' },
      expectedState: 'QUEUED',
    },
  ])(
    'records the result of $label without immediately resending',
    async ({ result, expectedState }) => {
      claim.query
        .mockResolvedValueOnce([recipient()])
        .mockResolvedValueOnce([candidate(0)])
        .mockResolvedValue([]);
      send.mockResolvedValueOnce(result);

      await service.dispatch(admin, companyId, [intentId]);
      await service.dispatch(admin, companyId, [intentId]);

      expect(send).toHaveBeenCalledTimes(1);
      const leaseToken = claim.query.mock.calls[0][1][3];
      expect(claim.query).toHaveBeenCalledWith(
        expect.stringContaining('lease_token'),
        [
          companyId,
          intentId,
          leaseToken,
          expectedState,
          null,
          result.code,
          '{}',
        ],
      );
    },
  );
});
