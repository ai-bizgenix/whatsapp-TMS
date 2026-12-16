import type { DataSource, EntityManager } from 'typeorm';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskService } from '../task/task.service';
import {
  type DashboardInteractive,
  validDashboardInteractive,
} from './dashboard-interactive';
import { EmployeeAssignmentNotifications } from './employee-assignment-notifications.service';
import { MetaWhatsappClient, type SendResult } from './meta-whatsapp.client';
import { customerServiceWindowMs } from './notification-window-tracker';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import {
  type SupervisorActionReply,
  WhatsAppSupervisorActionsService,
} from './whatsapp-supervisor-actions.service';
import {
  buildSupervisorEmployeeList,
  supervisorAssignmentPurpose as assignedPurpose,
  supervisorEmployeeListPurpose as listPurpose,
  supervisorListLifetimeMs,
  type SupervisorSelectionContext,
} from './whatsapp-supervisor-list';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const now = Date.parse('2026-12-04T10:00:00.000Z');
const channel = '1000000001';
const number = '+919000000001';
const company = 'company';
const department = 'department';
const assignment = 'assignment';
const task = 'task';
const notification = 'notification';
const supervisorName = 'Fixture Supervisor';
const role: Actor = {
  id: 'supervisor',
  role: 'SUPERVISOR',
  display_name: supervisorName,
  email: 'supervisor@example.test',
  auth_version: 2,
};
const scope: WorkScope = {
  companyId: company,
  companyName: 'Fixture company',
  employeeId: 'supervisor-employee',
  supervisorDepartmentIds: [department],
};

type List = Extract<DashboardInteractive, { type: 'list' }>;
type Content = { purpose: string } & Partial<SupervisorSelectionContext>;
type Notice = {
  id: string;
  providerId: string | null;
  state: string;
  related: string | null;
  content: Content;
  lease?: string;
  error?: string | null;
};
type Candidate = { employeeId: string; name: string };

function reply(
  overrides: Partial<SupervisorActionReply> = {},
): SupervisorActionReply {
  return {
    channel,
    number,
    messageId: 'wamid.inbound-1',
    contextId: 'wamid.notification',
    timestamp: now,
    replyId: 'st_unknown',
    replyType: 'list_reply',
    ...overrides,
  };
}

function candidates(count: number): Candidate[] {
  return Array.from({ length: count }, (_, index) => ({
    employeeId: `internal-employee-${index}`,
    name: index < 2 ? 'Duplicate name' : `Employee ${index + 1}`,
  }));
}

function fixture(employeeCount = 0) {
  const current = {
    time: now,
    taskStatus: 'IN_PROGRESS',
    assignmentStatus: 'IN_PROGRESS',
    supervisorName,
    departmentId: department as string | null,
    active: true,
    companyIds: [company],
    employees: candidates(employeeCount),
    afterPrepare: undefined as (() => void) | undefined,
    failNextReplyInsert: false,
  };
  jest.spyOn(Date, 'now').mockImplementation(() => current.time);

  const firstPage = buildSupervisorEmployeeList({
    items: current.employees.slice(0, 10),
    hasMore: employeeCount > 10,
    offset: 0,
    body: 'Task: Check dispatch stock',
    selection: {
      departmentId: department,
      supervisorId: role.id,
      authVersion: role.auth_version,
      expiresAt: now + supervisorListLifetimeMs,
    },
  });
  const initialPage = {
    providerId: 'wamid.notification',
    list: firstPage?.list,
  };
  const notices = new Map<string, Notice>([
    [
      notification,
      {
        id: notification,
        providerId: initialPage.providerId,
        state: 'SUBMITTED',
        related: null,
        content: {
          purpose: assignedPurpose,
          ...firstPage?.selection,
        },
      },
    ],
  ]);
  const inbound = new Map<string, { id: string; content: Content }>();
  const sent: { text?: string; list?: List; providerId: string }[] = [];
  const forwarded = new Map<string, string>();
  const notificationIntents = new Set<string>();
  let committedIntents = new Set<string>();

  function submitted(values: unknown[]) {
    const [senderChannel, providerId, peer] = values;
    if (senderChannel !== channel || peer !== number) return;
    return [...notices.values()].find(
      (notice) =>
        notice.providerId === providerId && notice.state === 'SUBMITTED',
    );
  }

  const discover = jest.fn<Promise<unknown[]>, [string, unknown[]]>(
    async (_sql, values) => {
      const context = submitted(values);
      const authorized = (values[3] as string[]).includes(company);
      return authorized &&
        context &&
        [assignedPurpose, listPurpose].includes(context.content.purpose)
        ? [{ companyId: company }]
        : [];
    },
  );

  const query = jest.fn<Promise<unknown[]>, [string, unknown[]]>(
    async (sql, values) => {
      if (
        sql.startsWith("SELECT to_regclass('public.task_reschedule_requests')")
      )
        return [{ reschedules: true }];
      if (sql.startsWith('SELECT msg.id')) {
        const [scopeCompany, scopeEmployee, senderChannel, providerId, peer] =
          values;
        const context = submitted([senderChannel, providerId, peer]);
        if (
          !context ||
          ![assignedPurpose, listPurpose].includes(context.content.purpose) ||
          scopeCompany !== company ||
          scopeEmployee !== scope.employeeId
        )
          return [];
        return [
          {
            id: context.id,
            notificationId:
              context.content.purpose === assignedPurpose
                ? context.id
                : context.related,
            taskId: task,
            assignmentId: assignment,
            content: context.content,
          },
        ];
      }
      if (sql.startsWith('SELECT department_id')) {
        return [
          { departmentId: current.departmentId, status: current.taskStatus },
        ];
      }
      if (sql.startsWith('SELECT a.status')) {
        return current.active
          ? [
              {
                status: current.assignmentStatus,
                supervisorName: current.supervisorName,
              },
            ]
          : [];
      }
      if (sql.includes("'INBOUND_ACTION', 'PROCESSED'")) {
        const key = `${values[1]}:${values[2]}`;
        if (inbound.has(key)) return [];
        const entry = {
          id: `inbound-${inbound.size + 1}`,
          content: { purpose: 'SUPERVISOR_TASK_ACTION' },
        };
        inbound.set(key, entry);
        return [{ id: entry.id }];
      }
      if (sql.includes("'OUTBOUND', 'REPLY', 'SENDING'")) {
        if (current.failNextReplyInsert) {
          current.failNextReplyInsert = false;
          throw new Error('Reply insert failed');
        }
        const id = `outbound-${notices.size}`;
        notices.set(id, {
          id,
          providerId: null,
          state: 'SENDING',
          related: String(values[7]),
          content: JSON.parse(String(values[8])) as Content,
          lease: String(values[9]),
        });
        return [{ id }];
      }
      if (sql.startsWith('UPDATE public.whatsapp_messages SET state')) {
        const record = notices.get(String(values[1]));
        expect(record.lease).toBe(values[2]);
        record.state = String(values[3]);
        record.providerId = values[4] as string | null;
        record.error = values[5] as string | null;
        return [];
      }
      throw new Error(`Unexpected query: ${sql.split('\n')[0]}`);
    },
  );

  const manager = { query } as unknown as EntityManager;
  const core = new CoreService();
  jest
    .spyOn(core, 'db')
    .mockResolvedValue({ query: discover } as unknown as DataSource);
  let transactionTail = Promise.resolve();
  jest
    .spyOn(core, 'scoped')
    .mockImplementation((actor, companyId, _owner, operation) => {
      const completed = transactionTail.then(async () => {
        expect(actor).toBe(role);
        expect(companyId).toBe(company);
        const before = notices.size;
        const snapshots = {
          notices: structuredClone(notices),
          inbound: structuredClone(inbound),
          forwarded: new Map(forwarded),
          intents: new Set(notificationIntents),
        };
        try {
          const result = await operation(manager, scope);
          committedIntents = new Set(notificationIntents);
          if (notices.size > before) current.afterPrepare?.();
          return result;
        } catch (error) {
          notices.clear();
          for (const [key, value] of snapshots.notices) notices.set(key, value);
          inbound.clear();
          for (const [key, value] of snapshots.inbound) inbound.set(key, value);
          forwarded.clear();
          for (const [key, value] of snapshots.forwarded)
            forwarded.set(key, value);
          notificationIntents.clear();
          for (const value of snapshots.intents) notificationIntents.add(value);
          throw error;
        }
      });
      transactionTail = completed.then(
        () => undefined,
        () => undefined,
      );
      return completed;
    });
  const access = new WhatsAppDashboardAccessService(core);
  const resolve = jest
    .spyOn(access, 'resolve')
    .mockImplementation(async () => ({
      actor: role,
      memberships: current.companyIds.map((companyId) => ({
        companyId,
        companyName: 'Fixture company',
        employeeId: scope.employeeId,
      })),
    }));

  const tasks = new TaskService(core);
  const forward = jest
    .spyOn(tasks, 'forward')
    .mockRejectedValue(
      new Error('The Web endpoint wrapper requires a session'),
    );
  const forwardInCompany = jest
    .spyOn(tasks, 'forwardInCompany')
    .mockImplementation(
      async (_manager, _actor, _scope, _taskId, employeeId) => {
        if (
          !current.employees.some(
            (employee) => employee.employeeId === employeeId,
          )
        )
          throw new ConflictException(
            'Choose an active employee in the task department.',
          );
        if (forwarded.has(employeeId))
          return { task: { id: task }, added: false, assignmentId: undefined };
        const assignmentId = `employee-assignment-${forwarded.size + 1}`;
        forwarded.set(employeeId, assignmentId);
        return { task: { id: task }, added: true, assignmentId };
      },
    );
  const lookup = jest
    .spyOn(tasks, 'forwardCandidatesInCompany')
    .mockImplementation(
      async (
        _manager,
        _actor,
        _scope,
        _taskId,
        { offset, limit, employeeId },
      ) => {
        const eligible = employeeId
          ? current.employees.filter(
              (employee) => employee.employeeId === employeeId,
            )
          : current.employees;
        return {
          items: eligible.slice(offset, offset + limit),
          hasMore: eligible.length > offset + limit,
          departmentId: department,
        };
      },
    );

  const meta = new MetaWhatsappClient();
  function submittedResponse(response: {
    text?: string;
    list?: List;
  }): SendResult {
    const providerId = `wamid.response-${sent.length + 1}`;
    sent.push({ ...response, providerId });
    return { state: 'SUBMITTED', messageId: providerId };
  }
  const sendText = jest
    .spyOn(meta, 'sendText')
    .mockImplementation(async (peer, text) => {
      expect(peer).toBe(number);
      return submittedResponse({ text });
    });
  const sendInteractive = jest
    .spyOn(meta, 'sendInteractive')
    .mockImplementation(async (peer, interactive) => {
      expect(peer).toBe(number);
      expect(interactive.type).toBe('list');
      expect(validDashboardInteractive(interactive)).toBe(true);
      return submittedResponse({ list: interactive as List });
    });
  const employeeAssignments = new EmployeeAssignmentNotifications(core, meta);
  const enqueueEmployee = jest.spyOn(employeeAssignments, 'enqueue');
  enqueueEmployee.mockImplementation(
    async (_manager, companyId, actor, ids, assignedBy) => {
      expect(_manager).toBe(manager);
      expect(companyId).toBe(company);
      expect(actor).toBe(role);
      expect(assignedBy).toBe(current.supervisorName);
      expect(ids.every((id) => [...forwarded.values()].includes(id))).toBe(
        true,
      );
      return ids.map((id) => {
        const intent = 'employee-intent:' + id;
        notificationIntents.add(intent);
        return intent;
      });
    },
  );
  const dispatchEmployee = jest.spyOn(employeeAssignments, 'dispatch');
  dispatchEmployee.mockImplementation(async (actor, companyId, ids) => {
    expect(actor).toBe(role);
    expect(companyId).toBe(company);
    expect(ids.every((id) => committedIntents.has(id))).toBe(true);
  });
  const service = new WhatsAppSupervisorActionsService(
    core,
    access,
    tasks,
    meta,
    employeeAssignments,
  );
  return {
    current,
    initialPage,
    query,
    discover,
    notices,
    inbound,
    sent,
    resolve,
    forward,
    forwardInCompany,
    forwarded,
    notificationIntents,
    enqueueEmployee,
    dispatchEmployee,
    lookup,
    sendText,
    sendInteractive,
    service,
  };
}

function select(
  message: { list?: List; providerId: string },
  title: string,
  messageId: string,
) {
  const row = message.list.action.sections
    .flatMap(({ rows }) => rows)
    .find((row) => row.title === title);
  return reply({
    replyType: 'list_reply',
    replyId: row.id,
    contextId: message.providerId,
    messageId,
  });
}

describe('Supervisor task WhatsApp actions', () => {
  const environment = process.env;
  beforeEach(() => {
    process.env = { ...environment, WHATSAPP_PHONE_NUMBER_ID: channel };
  });
  afterEach(() => {
    process.env = environment;
    jest.restoreAllMocks();
  });

  it('forwards a row selected from the original notification without sending an intermediate list', async () => {
    const {
      service,
      initialPage,
      inbound,
      query,
      current,
      lookup,
      sent,
      forward,
      forwardInCompany,
      enqueueEmployee,
      sendInteractive,
    } = fixture(2);
    expect(initialPage.list.action.button).toBe('Forward to Employee');
    expect(sent).toHaveLength(0);
    const event = select(initialPage, 'Duplicate name', 'wamid.selection');
    await service.receive(event);

    expect(inbound.has(`${channel}:${event.messageId}`)).toBe(true);
    expect(sent.map(({ text }) => text)).toEqual([
      'Task forwarded to the selected employee.',
    ]);
    expect(current.active).toBe(true);
    expect(current.taskStatus).toBe('IN_PROGRESS');
    expect(current.assignmentStatus).toBe('IN_PROGRESS');
    expect(lookup).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
    expect(forwardInCompany).toHaveBeenCalledTimes(1);
    expect(enqueueEmployee).toHaveBeenCalledTimes(1);
    expect(sendInteractive).not.toHaveBeenCalled();
    expect(
      query.mock.calls.find(([sql]) =>
        sql.includes("'INBOUND_ACTION', 'PROCESSED'"),
      )?.[0],
    ).toContain('ON CONFLICT (provider_channel_id, inbound_event_key)');
    expect(
      query.mock.calls.find(([sql]) => sql.startsWith('SELECT msg.id'))?.[0],
    ).toContain('FOR UPDATE OF original');
  });

  it.each([
    'wrong sender',
    'foreign company',
    'inactive supervisor',
    'inactive assignment',
    'wrong channel',
    'unrelated notification',
  ])('ignores %s without a ledger write or Meta call', async (reason) => {
    const {
      service,
      initialPage,
      current,
      query,
      resolve,
      sent,
      forwardInCompany,
      enqueueEmployee,
    } = fixture(2);
    const event = select(initialPage, 'Duplicate name', 'wamid.selection');
    if (reason === 'wrong sender') event.number = '+919000000002';
    if (reason === 'foreign company') current.companyIds = ['other-company'];
    if (reason === 'inactive supervisor')
      resolve.mockRejectedValueOnce(new ForbiddenException());
    if (reason === 'inactive assignment') current.active = false;
    if (reason === 'wrong channel') event.channel = '1000000002';
    if (reason === 'unrelated notification') event.contextId = 'wamid.unknown';
    await service.receive(event);
    expect(sent).toHaveLength(0);
    expect(query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(
      false,
    );
    expect(forwardInCompany).not.toHaveBeenCalled();
    expect(enqueueEmployee).not.toHaveBeenCalled();
  });

  it.each([null, 'unmanaged-department'])(
    'rejects a selection when the task department changes to %s',
    async (departmentId) => {
      const { service, initialPage, current, lookup, forwardInCompany, sent } =
        fixture(2);
      current.departmentId = departmentId;
      await service.receive(
        select(initialPage, 'Duplicate name', 'wamid.selection'),
      );
      expect(sent[0]?.text).toMatch(/unavailable|needs a department/);
      expect(lookup).not.toHaveBeenCalled();
      expect(forwardInCompany).not.toHaveBeenCalled();
    },
  );

  it.each(['assignmentStatus', 'taskStatus'] as const)(
    'rejects row selection after %s becomes completed',
    async (status) => {
      const { service, initialPage, current, forwardInCompany, sent } =
        fixture(2);
      current[status] = 'COMPLETED';
      await service.receive(
        select(initialPage, 'Duplicate name', 'wamid.completed-selection'),
      );
      expect(sent[0]?.text).toMatch(/unavailable/);
      expect(forwardInCompany).not.toHaveBeenCalled();
    },
  );

  it('keeps company assignment and expiry through multiple pages with at most ten rows each', async () => {
    const { service, initialPage, current, lookup, notices, sent } =
      fixture(20);
    current.time += 5_000;
    const next = select(initialPage, 'Next page', 'wamid.page-2');
    await Promise.all([service.receive(next), service.receive(next)]);
    await service.receive(select(sent[0], 'Next page', 'wamid.page-3'));
    await service.receive(
      select(sent[1], 'Previous page', 'wamid.back-page-2'),
    );
    expect(
      [initialPage, ...sent].map(({ list }) =>
        list.action.sections.reduce(
          (total, { rows }) => total + rows.length,
          0,
        ),
      ),
    ).toEqual([9, 10, 5, 10]);
    expect(
      lookup.mock.calls.map(([, actor, currentScope, taskId, options]) => [
        actor.id,
        currentScope.companyId,
        taskId,
        options.offset,
        options.limit,
        options.expectedAssignmentId,
        options.expectedDepartmentId,
      ]),
    ).toEqual([
      [role.id, company, task, 8, 8, assignment, department],
      [role.id, company, task, 16, 8, assignment, department],
      [role.id, company, task, 8, 8, assignment, department],
    ]);
    const lists = [...notices.values()].filter(
      ({ content }) => content.purpose === listPurpose,
    );
    expect(lists).toHaveLength(3);
    const first = notices.get(notification);
    expect(lists.map(({ content }) => content.expiresAt)).toEqual(
      Array(3).fill(first.content.expiresAt),
    );
    expect(
      [first, ...lists.slice(0, 2)].flatMap(({ content }) =>
        content.offers.flatMap((offer) =>
          'employeeId' in offer ? [offer.employeeId] : [],
        ),
      ),
    ).toEqual(current.employees.map(({ employeeId }) => employeeId));
    for (const page of lists) {
      expect(page.related).toBe(notification);
      expect(page.content).toMatchObject({
        departmentId: department,
        supervisorId: role.id,
        authVersion: role.auth_version,
      });
    }
  });

  it.each(['expired', 'altered', 'outdated authorization'])(
    'rejects an %s list offer before querying candidates again',
    async (reason) => {
      const {
        service,
        initialPage,
        current,
        notices,
        sent,
        lookup,
        forwardInCompany,
        enqueueEmployee,
      } = fixture(2);
      const event = select(initialPage, 'Duplicate name', 'wamid.selection');
      if (reason === 'expired') {
        current.time += supervisorListLifetimeMs;
        event.timestamp = current.time;
      } else if (reason === 'altered') {
        event.replyId = 'st_tampered';
      } else {
        notices.get(notification).content.authVersion = role.auth_version - 1;
      }
      await service.receive(event);
      expect(lookup).not.toHaveBeenCalled();
      expect(forwardInCompany).not.toHaveBeenCalled();
      expect(enqueueEmployee).not.toHaveBeenCalled();
      expect(sent.at(-1)?.text).toMatch(/employee list has expired or changed/);
    },
  );

  it('forwards on the same task and sends the Employee template after commit', async () => {
    process.env = {
      NODE_ENV: 'development',
      WHATSAPP_PHONE_NUMBER_ID: channel,
      WHATSAPP_GRAPH_API_TOKEN: 'fixture-token',
      WHATSAPP_GRAPH_API_VERSION: 'v25.0',
    };
    const {
      service,
      initialPage,
      current,
      query,
      sent,
      lookup,
      forward,
      forwardInCompany,
      forwarded,
      notificationIntents,
      enqueueEmployee,
      dispatchEmployee,
    } = fixture(2);
    enqueueEmployee.mockImplementation(
      EmployeeAssignmentNotifications.prototype.enqueue,
    );
    dispatchEmployee.mockImplementation(
      EmployeeAssignmentNotifications.prototype.dispatch,
    );
    const event = select(initialPage, 'Duplicate name', 'wamid.selection');
    const { employeeId, name: employeeName } = current.employees[0];
    current.supervisorName = 'Scoped Supervisor display name';
    const employeeNumber = '+919000000002';
    const title = 'Check dispatch stock';
    const dueDate = '05-12-2026';
    const queryAction = query.getMockImplementation();
    let assignedBy: unknown;
    query.mockImplementation(async (sql, values) => {
      if (sql.startsWith('WITH assignments AS')) {
        const id = 'employee-intent:' + forwarded.get(employeeId);
        expect(values[1]).toEqual([forwarded.get(employeeId)]);
        assignedBy = values[3];
        notificationIntents.add(id);
        return [{ id }];
      }
      if (sql.startsWith('SELECT n.state')) {
        expect(notificationIntents.has(String(values[1]))).toBe(true);
        return [
          {
            state: 'QUEUED',
            storedChannel: channel,
            peerNumber: employeeNumber,
            employeeName,
            departmentId: department,
            title,
            assignedBy,
            dueDate,
            recipientEligible: true,
          },
        ];
      }
      if (sql.startsWith('UPDATE public.whatsapp_messages\n')) return [];
      return queryAction(sql, values);
    });
    let committed = false;
    current.afterPrepare = () => {
      committed = true;
    };
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      expect(committed).toBe(true);
      return Promise.resolve(
        new Response(JSON.stringify({ messages: [{ id: 'wamid.employee' }] })),
      );
    });
    await service.receive(event);
    expect(lookup).not.toHaveBeenCalled();
    expect(forwardInCompany).toHaveBeenCalledWith(
      expect.anything(),
      role,
      scope,
      task,
      employeeId,
      {
        expectedAssignmentId: assignment,
        expectedDepartmentId: department,
      },
    );
    expect(
      query.mock.calls
        .filter(([sql]) => sql.startsWith('SELECT department_id'))
        .at(-1)?.[0],
    ).toContain('FOR UPDATE');
    const assignmentId = forwarded.get(employeeId);
    expect(assignmentId).toBe('employee-assignment-1');
    expect(forwarded.size).toBe(1);
    expect(enqueueEmployee).toHaveBeenCalledWith(
      expect.anything(),
      company,
      role,
      [assignmentId],
      current.supervisorName,
    );
    expect([...notificationIntents]).toEqual([
      'employee-intent:' + assignmentId,
    ]);
    expect(dispatchEmployee).toHaveBeenCalledWith(role, company, [
      'employee-intent:' + assignmentId,
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      messaging_product: 'whatsapp',
      to: employeeNumber.slice(1),
      type: 'template',
      template: {
        name: 'new_task_assigned',
        language: { code: 'en' },
        components: [
          {
            type: 'body',
            parameters: [
              employeeName,
              current.supervisorName,
              title,
              dueDate,
            ].map((text) => ({ type: 'text', text })),
          },
        ],
      },
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('SET state = $4, provider_message_id = $5'),
      [
        company,
        'employee-intent:' + assignmentId,
        expect.any(String),
        'SUBMITTED',
        'wamid.employee',
        null,
      ],
    );
    expect(sent.at(-1)?.text).toBe('Task forwarded to the selected employee.');
    expect(forward).not.toHaveBeenCalled();
  });

  it.each(['company', 'department', 'active account', 'active membership'])(
    'does not forward or notify when the selected employee loses eligibility for %s',
    async () => {
      const {
        service,
        initialPage,
        current,
        sent,
        forwardInCompany,
        forwarded,
        enqueueEmployee,
        dispatchEmployee,
      } = fixture(2);
      const event = select(initialPage, 'Duplicate name', 'wamid.selection');
      // TaskService owns the exact company, department, and membership query.
      current.employees.shift();
      await service.receive(event);
      expect(forwardInCompany).toHaveBeenCalledTimes(1);
      expect(forwarded.size).toBe(0);
      expect(enqueueEmployee).not.toHaveBeenCalled();
      expect(dispatchEmployee).not.toHaveBeenCalled();
      expect(sent.at(-1)?.text).toMatch(/no longer eligible/);
    },
  );

  it('handles a pre-existing active Employee assignment without adding an intent', async () => {
    const {
      service,
      initialPage,
      current,
      sent,
      forwarded,
      enqueueEmployee,
      dispatchEmployee,
    } = fixture(2);
    forwarded.set(current.employees[0].employeeId, 'already-active');
    await service.receive(
      select(initialPage, 'Duplicate name', 'wamid.selection'),
    );
    expect(sent.at(-1)?.text).toBe(
      'This employee is already assigned to the task.',
    );
    expect([...forwarded.values()]).toEqual(['already-active']);
    expect(enqueueEmployee).not.toHaveBeenCalled();
    expect(dispatchEmployee).not.toHaveBeenCalled();
  });

  it('dispatches the committed Employee intent and queues the Supervisor reply when its window closes at commit', async () => {
    const {
      service,
      initialPage,
      current,
      notices,
      forwarded,
      dispatchEmployee,
      sendText,
      sendInteractive,
    } = fixture(2);
    current.afterPrepare = () => {
      current.time += customerServiceWindowMs;
    };
    await service.receive(
      select(initialPage, 'Duplicate name', 'wamid.selection'),
    );
    expect(forwarded.size).toBe(1);
    expect(dispatchEmployee).toHaveBeenCalledWith(role, company, [
      'employee-intent:employee-assignment-1',
    ]);
    expect(notices.get('outbound-1')).toMatchObject({
      state: 'QUEUED',
      error: 'RECIPIENT_WINDOW_UNCONFIRMED',
    });
    expect(sendText).not.toHaveBeenCalled();
    expect(sendInteractive).not.toHaveBeenCalled();
  });

  it('serializes concurrent selections and prevents notification duplicates on webhook replay', async () => {
    const {
      service,
      initialPage,
      sent,
      inbound,
      forwarded,
      forwardInCompany,
      notificationIntents,
      enqueueEmployee,
      dispatchEmployee,
    } = fixture(2);
    const event = select(
      initialPage,
      'Duplicate name',
      'wamid.duplicate-selection',
    );
    await Promise.all([
      service.receive(event),
      service.receive(event),
      service.receive({
        ...event,
        messageId: 'wamid.different-selection',
      }),
    ]);
    expect(forwardInCompany).toHaveBeenCalledTimes(2);
    expect(forwarded.size).toBe(1);
    expect(enqueueEmployee).toHaveBeenCalledTimes(1);
    expect(dispatchEmployee).toHaveBeenCalledTimes(1);
    expect(notificationIntents.size).toBe(1);
    expect(inbound.size).toBe(2);
    expect(sent.map(({ text }) => text)).toEqual(
      expect.arrayContaining([
        'Task forwarded to the selected employee.',
        'This employee is already assigned to the task.',
      ]),
    );
    expect(sent).toHaveLength(2);
  });

  it('rolls back the forwarding, inbound claim, and Employee intent together before any send', async () => {
    const {
      service,
      initialPage,
      current,
      inbound,
      forwarded,
      notificationIntents,
      enqueueEmployee,
      dispatchEmployee,
      sendText,
    } = fixture(2);
    const event = select(
      initialPage,
      'Duplicate name',
      'wamid.retry-selection',
    );
    current.failNextReplyInsert = true;
    await expect(service.receive(event)).rejects.toThrow('Reply insert failed');
    expect(enqueueEmployee).toHaveBeenCalledTimes(1);
    expect(inbound.has(`${channel}:${event.messageId}`)).toBe(false);
    expect(forwarded.size).toBe(0);
    expect(notificationIntents.size).toBe(0);
    expect(dispatchEmployee).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();

    await service.receive(event);
    expect(inbound.has(`${channel}:${event.messageId}`)).toBe(true);
    expect(forwarded.size).toBe(1);
    expect(notificationIntents.size).toBe(1);
    expect(dispatchEmployee).toHaveBeenCalledTimes(1);
  });
});
