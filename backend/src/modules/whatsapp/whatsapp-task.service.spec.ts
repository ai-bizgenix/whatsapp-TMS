import { Logger } from '@nestjs/common';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataSource, EntityManager } from 'typeorm';
import { QueryFailedError } from 'typeorm';
import { Actor, CoreService, WorkScope } from '../core/core.service';
import { TaskService } from '../task/task.service';
import { EmployeeAssignmentNotifications } from './employee-assignment-notifications.service';
import { MetaWhatsappClient } from './meta-whatsapp.client';
import { WhatsAppNotificationWindowTracker } from './notification-window-tracker';
import { SupervisorAssignmentNotifications } from './supervisor-assignment-notifications.service';
import { WhatsAppTaskService } from './whatsapp-task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('WhatsApp task notifications', () => {
  const environment = process.env;
  const assignmentValues = [
    'Recipient',
    'Paras',
    'Store',
    'Dispatch',
    'Test',
    '27-11-2026',
  ];
  const description = 'Fixture task';
  const referenceId = 'TSK-A7K29P';
  const assignmentId = '00000000-0000-4000-8000-000000000002';
  const forwardingCandidateId = '00000000-0000-4000-8000-000000000003';
  const supervisorId = '00000000-0000-4000-8000-000000000004';
  const now = Date.now();
  const recipient = '+919000005030';
  const scope: WorkScope = {
    companyId: 'company',
    companyName: 'Paras',
    employeeId: null,
  };
  const actor: Actor = {
    id: '00000000-0000-4000-8000-000000000001',
    role: 'ADMIN',
    display_name: 'Sender',
    email: 'sender@example.test',
    auth_version: 1,
  };
  const command = {
    channel: '123456',
    number: '+919000009898',
    messageId: 'command',
    timestamp: now,
    body: [
      'TASK',
      'Company: Paras',
      'Subcategory: Store',
      'Department: Dispatch',
      'Title: Test',
      'Assign To: Recipient',
      'Due Date: 27-11-2026',
      'Description: Fixture task',
    ].join('\n'),
  };
  let service: WhatsAppTaskService;
  let createService: (cacheFile?: string | null) => WhatsAppTaskService;
  let create: jest.SpyInstance;
  let resolveAssignee: jest.SpyInstance;
  let resolveTestAssignee: jest.SpyInstance;
  let send: jest.SpyInstance;
  let template: jest.SpyInstance;
  let query: jest.Mock;
  let database: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;
  let recipientIsSupervisor: boolean;
  let recipientVerified: boolean;
  let recipientActive: boolean;
  let recipientInDepartment: boolean;
  let recipientHasWhatsAppNumber: boolean;
  let senderActive: boolean;
  let senderVerified: boolean;
  let senderMembershipActive: boolean;
  let senderCompanyActive: boolean;
  let registeredCompanyName: string;
  let registeredSenderPhone: string;
  let managedDepartments: string[];
  let resolvedSubcategory: string;

  async function openWindow(
    timestamp = now,
    channel = command.channel,
    number = recipient,
  ) {
    await service.receive({
      ...command,
      channel,
      number,
      messageId: 'recipient-message',
      timestamp,
      body: 'Hi',
    });
  }

  function configureUnverifiedSupervisor() {
    actor.role = 'SUPERVISOR';
    senderVerified = false;
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_SUPERVISOR =
      actor.id + ':' + command.number;
  }

  function mockAssignmentTransport() {
    Object.assign(process.env, {
      WHATSAPP_PHONE_NUMBER_ID: command.channel,
      WHATSAPP_GRAPH_API_TOKEN: 'fixture-token',
      WHATSAPP_GRAPH_API_VERSION: 'v25.0',
    });
    return jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          JSON.stringify({ messages: [{ id: 'wamid.assignment' }] }),
        ),
      );
  }

  function mockTemplateTransport() {
    process.env.WHATSAPP_TASK_ASSIGNMENT_LANGUAGE = 'en_US';
    template.mockRestore();
    return mockAssignmentTransport();
  }

  function expectAssignmentPayload(
    fetchMock: ReturnType<typeof mockTemplateTransport>,
  ) {
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      messaging_product: 'whatsapp',
      to: recipient.slice(1),
      type: 'template',
      template: {
        name: '_tms_task_assignment',
        language: { code: 'en_US' },
        components: [
          {
            type: 'body',
            parameters: [...assignmentValues, description].map((text) => ({
              type: 'text',
              text,
            })),
          },
        ],
      },
    });
  }

  beforeEach(() => {
    process.env = {
      NODE_ENV: 'development',
      WHATSAPP_TASK_NOTIFICATION_TEST_MODE: 'true',
      WHATSAPP_APP_SECRET: 'fixture-window-cache-key',
      WHATSAPP_TEAM_USER_IDS: actor.id,
    };
    actor.role = 'ADMIN';
    recipientIsSupervisor = false;
    recipientVerified = true;
    recipientActive = true;
    recipientInDepartment = true;
    recipientHasWhatsAppNumber = true;
    senderActive = true;
    senderVerified = true;
    senderMembershipActive = true;
    senderCompanyActive = true;
    registeredCompanyName = 'Paras';
    registeredSenderPhone = command.number;
    managedDepartments = ['dispatch'];
    resolvedSubcategory = 'Store';
    const core = new CoreService();
    const meta = new MetaWhatsappClient();
    const tasks = new TaskService(
      core,
      new SupervisorAssignmentNotifications(core, meta),
      new EmployeeAssignmentNotifications(core, meta),
    );
    const intents = new Set<string>();
    const inboundEvents = new Set<string>();
    const notification = {
      peerNumber: recipient,
      title: 'Test',
      assignedBy: actor.display_name,
      dueDate: '27-11-2026',
    };
    query = jest.fn(async (sql: string, parameters?: unknown[]) => {
      if (sql.includes("'supervisor-assignment:'"))
        return recipientIsSupervisor ? [{ id: 'supervisor-intent' }] : [];
      if (sql.includes("'employee-assignment:'"))
        return recipientIsSupervisor ? [] : [{ id: 'employee-intent' }];
      if (sql.includes('eligible.window_expires_at AS'))
        return [
          {
            ...notification,
            taskId: 'task',
            departmentId: 'dispatch',
            supervisorId,
            authVersion: 1,
            windowExpiresAt: new Date(now + 3600_000),
          },
        ];
      if (sql.includes('SELECT e.id AS "employeeId", e.name'))
        return [{ employeeId: forwardingCandidateId, name: 'Eligible Staff' }];
      if (sql.includes('e.name AS "employeeName"'))
        return [
          {
            ...notification,
            state: 'QUEUED',
            storedChannel: command.channel,
            departmentId: 'dispatch',
            employeeName: 'Recipient',
            recipientEligible: true,
          },
        ];
      if (sql.includes('SELECT id, role, display_name')) {
        const teamIds = parameters[1];
        const eligibleCandidate =
          actor.role === 'ADMIN'
            ? parameters[0] === registeredSenderPhone
            : Array.isArray(teamIds) && teamIds.includes(actor.id);
        return senderActive && eligibleCandidate ? [actor] : [];
      }
      if (sql.includes('SELECT c.name FROM public.companies')) {
        const exactPhone = parameters[5] === registeredSenderPhone;
        const exactCompany = parameters[1] === registeredCompanyName;
        return exactPhone &&
          exactCompany &&
          senderActive &&
          senderMembershipActive &&
          senderCompanyActive
          ? [{ name: 'Paras' }]
          : [];
      }
      if (sql.includes('FROM public.subcategories'))
        return [
          {
            subcategory: resolvedSubcategory,
            department_id: 'dispatch',
            department: 'Dispatch',
          },
        ];
      if (sql.includes('SELECT d.id FROM public.departments'))
        return [{ id: 'dispatch' }];
      if (sql.includes('WHATSAPP_UNVERIFIED'))
        return [{ reasons: recipientVerified ? [] : ['WHATSAPP_UNVERIFIED'] }];
      if (sql.includes('FROM public.employees')) {
        if (
          recipientIsSupervisor &&
          sql.includes("WHEN m.role = 'SUPERVISOR' THEN false")
        )
          return [];
        if (
          !recipientActive ||
          !recipientInDepartment ||
          !recipientHasWhatsAppNumber
        )
          return [];
        if (
          !recipientVerified &&
          sql.includes('AND e.whatsapp_verified_at IS NOT NULL')
        )
          return [];
        return [
          {
            id: 'employee',
            name: 'Recipient',
            phone: recipient,
            whatsappVerified: recipientVerified,
          },
        ];
      }
      if (sql.includes('TASK_NOTIFICATION_TEST')) {
        const key = String(parameters[2]);
        if (intents.has(key)) return [];
        intents.add(key);
        return [{ id: 'notification' }];
      }
      if (sql.includes('INBOUND_MESSAGE')) {
        const key = JSON.stringify(parameters.slice(1, 3));
        if (inboundEvents.has(key)) return [];
        inboundEvents.add(key);
        return [{ id: 'inbound' }];
      }
      if (sql.includes('TASK_CREATED')) return [{ id: 'sender-confirmation' }];
      return [];
    });
    const manager = { query } as unknown as EntityManager;
    database = jest.spyOn(core, 'db').mockResolvedValue({
      transaction: async (
        callback: (manager: EntityManager) => Promise<unknown>,
      ) => callback(manager),
    } as DataSource);
    jest
      .spyOn(core, 'membershipIds')
      .mockImplementation(async () =>
        senderMembershipActive ? [scope.companyId] : [],
      );
    jest
      .spyOn(core, 'scoped')
      .mockImplementation(async (sender, _company, _ownerOnly, callback) =>
        callback(manager, {
          ...scope,
          supervisorDepartmentIds:
            sender.role === 'SUPERVISOR' ? managedDepartments : undefined,
        }),
      );
    create = jest
      .spyOn(tasks, 'createInCompany')
      .mockImplementation(
        async (
          _manager,
          _actor,
          _scope,
          _body,
          _inbound,
          enqueueAssignments,
        ) => {
          await enqueueAssignments?.([{ id: assignmentId }]);
          return { id: 'task', referenceId };
        },
      );
    resolveAssignee = jest.spyOn(tasks, 'resolveWhatsAppAssignee');
    resolveTestAssignee = jest.spyOn(
      tasks,
      'resolveWhatsAppTestNotificationAssignee',
    );
    send = jest
      .spyOn(meta, 'sendText')
      .mockResolvedValue({ state: 'SUBMITTED', messageId: 'wamid.fixture' });
    template = jest
      .spyOn(meta, 'sendAssignment')
      .mockResolvedValue({ state: 'SUBMITTED', messageId: 'wamid.template' });
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    createService = (cacheFile = null) =>
      new WhatsAppTaskService(
        core,
        tasks,
        meta,
        new WhatsAppNotificationWindowTracker(cacheFile),
      );
    service = createService();
  });

  afterEach(() => {
    process.env = environment;
    jest.restoreAllMocks();
  });

  it.each([
    ['ADMIN', 'Employee'],
    ['ADMIN', 'Supervisor'],
    ['SUPERVISOR', 'Employee'],
  ] as const)(
    'sends only the test template for %s to %s',
    async (role, targetRole) => {
      actor.role = role;
      recipientIsSupervisor = targetRole === 'Supervisor';
      const fetchMock = mockTemplateTransport();
      await openWindow();
      await service.receive(command);
      expect(create).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalledWith(
        expect.stringMatching(
          /INSERT INTO public\.(?:tasks|task_assignments|task_assignment_history)\b/i,
        ),
        expect.anything(),
      );
      expect(resolveAssignee).not.toHaveBeenCalled();
      expect(resolveTestAssignee).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
      expectAssignmentPayload(fetchMock);
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining('attempt_count'),
        [
          scope.companyId,
          'notification',
          'SUBMITTED',
          'wamid.assignment',
          null,
        ],
      );
    },
  );

  it.each(['ADMIN', 'SUPERVISOR'] as const)(
    'creates a task for an unverified registered active %s sender',
    async (role) => {
      actor.role = role;
      senderVerified = false;
      process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';

      await service.receive(command);

      expect(senderVerified).toBe(false);
      expect(create).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(
        command.number,
        expect.stringContaining('Task assigned successfully!'),
      );
      const bindingQuery = query.mock.calls.find(([sql]) =>
        sql.includes('SELECT c.name FROM public.companies'),
      )?.[0];
      expect(bindingQuery).not.toContain('whatsapp_verified_at');
    },
  );

  it.each([
    ['', false],
    ['\nImportant: yes', true],
  ] as const)(
    'passes the explicit TASK importance to the shared writer for %j',
    async (marker, isImportant) => {
      process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';

      await service.receive({ ...command, body: command.body + marker });

      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][3]).toMatchObject({
        title: 'Test',
        description: 'Fixture task',
        dueDate: '2026-11-27',
        isImportant,
      });
    },
  );

  it('resolves an unverified Employee sender but preserves the task-creation role denial', async () => {
    actor.role = 'EMPLOYEE';
    senderVerified = false;
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';

    await service.receive(command);

    expect(senderVerified).toBe(false);
    expect(send).toHaveBeenCalledWith(
      command.number,
      'Your role cannot create tasks.',
    );
    expect(create).not.toHaveBeenCalled();
    expect(send.mock.calls[0][1]).not.toContain('Company access unavailable');
  });

  it.each([
    [
      'unknown number',
      () => {
        registeredSenderPhone = '+919000006666';
      },
    ],
    [
      'inactive user',
      () => {
        senderActive = false;
      },
    ],
    [
      'inactive company membership',
      () => {
        senderMembershipActive = false;
      },
    ],
    [
      'unauthorized company',
      () => {
        registeredCompanyName = 'Another company';
      },
    ],
  ])(
    'rejects a sender with %s even when WhatsApp verification is deferred',
    async (_case, arrange) => {
      senderVerified = false;
      arrange();

      await service.receive(command);

      expect(senderVerified).toBe(false);
      expect(create).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledWith(
        command.number,
        'Company access unavailable. Check the company name and your registered WhatsApp number.',
      );
    },
  );

  it.each([
    ['ADMIN', 'Employee'],
    ['ADMIN', 'Supervisor'],
    ['SUPERVISOR', 'Employee'],
  ] as const)(
    'sends the shared assignment notification for %s to %s',
    async (role, targetRole) => {
      actor.role = role;
      recipientIsSupervisor = targetRole === 'Supervisor';
      process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';
      resolvedSubcategory = 'Validated Store Name';
      const fetchMock = mockAssignmentTransport();

      await service.receive(command);

      expect(create).toHaveBeenCalledTimes(1);
      expect(resolveTestAssignee).not.toHaveBeenCalled();
      expect(template).not.toHaveBeenCalled();
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining(
          recipientIsSupervisor
            ? "'supervisor-assignment:'"
            : "'employee-assignment:'",
        ),
        expect.arrayContaining([scope.companyId, [assignmentId], actor.id]),
      );
      expect(query).not.toHaveBeenCalledWith(
        expect.stringContaining('"purpose":"TASK_ASSIGNED"'),
        expect.anything(),
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
      expect(payload).toEqual({
        messaging_product: 'whatsapp',
        to: recipient.slice(1),
        ...(recipientIsSupervisor
          ? {
              type: 'interactive',
              interactive: {
                type: 'list',
                body: {
                  text: '*NEW TASK*\n*Task: Test*\nAssigned by: Sender\nDue date: 27-11-2026',
                },
                action: {
                  button: 'Forward to Employee',
                  sections: [
                    {
                      title: 'Employees',
                      rows: [
                        {
                          id: expect.stringMatching(/^st_[a-f0-9-]{36}$/),
                          title: 'Eligible Staff',
                          description: 'Employee 1',
                        },
                      ],
                    },
                  ],
                },
              },
            }
          : {
              type: 'template',
              template: {
                name: 'new_task_assigned',
                language: { code: 'en' },
                components: [
                  {
                    type: 'body',
                    parameters: [
                      'Recipient',
                      'Sender',
                      'Test',
                      '27-11-2026',
                    ].map((text) => ({ type: 'text', text })),
                  },
                ],
              },
            }),
      });
      if (recipientIsSupervisor) {
        expect(query).toHaveBeenCalledWith(
          expect.stringContaining('SELECT e.id AS "employeeId", e.name'),
          [scope.companyId, 'dispatch', '', 'task', 11, 0],
        );
        const write = query.mock.calls.find(([statement]) =>
          statement.includes('content = content || $7::jsonb'),
        );
        expect(JSON.parse(String(write?.[1][6]))).toEqual({
          departmentId: 'dispatch',
          supervisorId,
          authVersion: 1,
          expiresAt: expect.any(Number),
          offers: [
            {
              id: payload.interactive.action.sections[0].rows[0].id,
              employeeId: forwardingCandidateId,
            },
          ],
        });
      }
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(
        command.number,
        [
          'Task assigned successfully!',
          '',
          'Task: Test',
          'Subcategory: Validated Store Name',
          'Assigned To: Recipient',
          'Due Date: 27-11-2026',
          'Description: Fixture task',
        ].join('\n'),
      );
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining('attempt_count'),
        [
          scope.companyId,
          'sender-confirmation',
          'SUBMITTED',
          'wamid.fixture',
          null,
        ],
      );
    },
  );

  describe('TASK confirmation text limits', () => {
    beforeEach(() => {
      process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';
    });

    function confirmation(taskDescription: string) {
      return (
        'Task assigned successfully!\n\n' +
        'Task: Test\nSubcategory: Store\nAssigned To: Recipient\n' +
        'Due Date: 27-11-2026\nDescription: ' +
        taskDescription
      );
    }

    function withDescription(taskDescription: string) {
      return {
        ...command,
        body: command.body.replace(
          'Description: Fixture task',
          'Description: ' + taskDescription,
        ),
      };
    }

    function sentParts(): string[] {
      expect(
        send.mock.calls.every(([number]) => number === command.number),
      ).toBe(true);
      const parts = send.mock.calls.map(([, text]) => text as string);
      expect(
        parts.every((part) => part.length > 0 && part.length <= 4096),
      ).toBe(true);
      return parts;
    }

    it.each([
      ['omitted', ''],
      ['empty', '\nDescription:'],
      ['whitespace-only', '\nDescription:  \t  '],
    ])('omits the line for %s description', async (_label, line) => {
      await service.receive({
        ...command,
        body: command.body.replace('\nDescription: Fixture task', line),
      });

      expect(create).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ description: '' }),
        expect.anything(),
        expect.any(Function),
      );
      expect(sentParts()).toEqual([
        'Task assigned successfully!\n\n' +
          'Task: Test\nSubcategory: Store\nAssigned To: Recipient\n' +
          'Due Date: 27-11-2026',
      ]);
      expect(template).not.toHaveBeenCalled();
    });

    it.each([4095, 4096, 4097])(
      'preserves the exact %i-character confirmation and its recipient',
      async (length) => {
        const taskDescription = 'x'.repeat(length - confirmation('').length);
        await service.receive(withDescription(taskDescription));

        const parts = sentParts();
        expect(parts).toHaveLength(length <= 4096 ? 1 : 2);
        expect(parts.join('')).toBe(confirmation(taskDescription));
        expect(parts.join('')).toHaveLength(length);
        expect(create).toHaveBeenCalledTimes(1);
        expect(template).not.toHaveBeenCalled();
      },
    );

    it('splits the reported 4,120-character resolved-name example', async () => {
      registeredCompanyName = 'C';
      resolvedSubcategory = 'S';
      const name = 'N'.repeat(120);
      const taskDescription = 'x'.repeat(3900);
      resolveAssignee.mockResolvedValue({
        id: 'employee',
        name,
        phone: recipient,
      });
      const body = [
        'TASK',
        'Company: C',
        'Subcategory: S',
        'Department: D',
        'Title: T',
        'Assign To: +12345678901',
        'Due Date: 30-11-2026',
        'Description: ' + taskDescription,
      ].join('\n');
      expect(body).toHaveLength(4012);

      await service.receive({ ...command, body });

      const parts = sentParts();
      expect(parts.map((part) => part.length)).toEqual([4096, 24]);
      expect(parts.join('')).toBe(
        'Task assigned successfully!\n\nTask: T\nSubcategory: S\n' +
          'Assigned To: ' +
          name +
          '\nDue Date: 30-11-2026\nDescription: ' +
          taskDescription,
      );
      expect(create).toHaveBeenCalledTimes(1);
    });

    it('preserves all 10,000 permitted description characters across three parts', async () => {
      const taskDescription = 'x'.repeat(10000);
      await service.receive(withDescription(taskDescription));

      const parts = sentParts();
      expect(parts).toHaveLength(3);
      expect(parts.join('')).toBe(confirmation(taskDescription));
      expect(create).toHaveBeenCalledWith(
        expect.anything(),
        actor,
        expect.anything(),
        expect.objectContaining({ description: taskDescription }),
        'inbound',
        expect.any(Function),
      );
    });

    it('preserves emoji and supplementary characters at split boundaries', async () => {
      const taskDescription =
        'x'.repeat(4095 - confirmation('').length) + '😀𝄞🚀'.repeat(900) + '文';
      await service.receive(withDescription(taskDescription));

      const parts = sentParts();
      expect(parts).toHaveLength(3);
      expect(parts[0]).toHaveLength(4095);
      expect(parts[1].startsWith('😀𝄞🚀')).toBe(true);
      expect(parts.join('')).toBe(confirmation(taskDescription));
      for (const part of parts)
        for (const character of Array.from(part))
          expect(/^[\uD800-\uDFFF]$/.test(character)).toBe(false);
    });

    it('awaits each submission before sending the next part in order', async () => {
      const taskDescription =
        'a'.repeat(4000) + 'b'.repeat(4000) + 'c'.repeat(2000);
      let acceptFirst: () => void;
      send.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            acceptFirst = () =>
              resolve({ state: 'SUBMITTED', messageId: 'wamid.first' });
          }),
      );
      const pending = service.receive(withDescription(taskDescription));
      await new Promise(setImmediate);
      expect(send).toHaveBeenCalledTimes(1);
      acceptFirst();
      await pending;

      const parts = sentParts();
      expect(parts).toHaveLength(3);
      expect(parts.join('')).toBe(confirmation(taskDescription));
      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({
          purpose: 'TASK_CREATED',
          state: 'SUBMITTED',
        }),
      );
    });

    it.each([
      ['FAILED', 'META_190', 0],
      ['FAILED', 'META_190', 1],
      ['UNCERTAIN', 'META_TRANSPORT_ERROR', 1],
      ['THROWN', 'META_TRANSPORT_ERROR', 1],
    ] as const)(
      'stops after %s (%s) with %i earlier parts and does not resend on duplicate inbound',
      async (state, code, earlierParts) => {
        if (earlierParts)
          send.mockResolvedValueOnce({
            state: 'SUBMITTED',
            messageId: 'wamid.first',
          });
        if (state === 'THROWN')
          send.mockRejectedValueOnce(new Error('fixture timeout'));
        else send.mockResolvedValueOnce({ state, code });

        const event = withDescription('x'.repeat(10000));
        await service.receive(event);
        await service.receive(event);

        expect(send).toHaveBeenCalledTimes(earlierParts + 1);
        expect(create).toHaveBeenCalledTimes(1);
        expect(template).not.toHaveBeenCalled();
        const outcome = state === 'THROWN' ? 'UNCERTAIN' : state;
        expect(warn).toHaveBeenCalledWith(
          'WhatsApp TASK_CREATED ' + outcome + ' (' + code + ').',
        );
        expect(query).toHaveBeenCalledWith(
          expect.stringContaining('attempt_count'),
          [scope.companyId, 'sender-confirmation', outcome, null, code],
        );
        expect(
          log.mock.calls.some(
            ([entry]) =>
              entry?.purpose === 'TASK_CREATED' && entry.state === 'SUBMITTED',
          ),
        ).toBe(false);
      },
    );

    it('rechecks the service window before submitting every part', async () => {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      send.mockImplementationOnce(async () => {
        clock.mockReturnValue(now + 86_400_000);
        return { state: 'SUBMITTED', messageId: 'wamid.first' };
      });

      await service.receive(withDescription('x'.repeat(10000)));

      expect(send).toHaveBeenCalledTimes(1);
      expect(template).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        'WhatsApp TASK_CREATED FAILED (SERVICE_WINDOW_EXPIRED).',
      );
    });
  });

  it('records an Employee assignment template rejection on the outbox intent', async () => {
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';
    const fetchMock = mockAssignmentTransport();
    const privateDetail = 'fixture-provider-error-detail';
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 132005, message: privateDetail },
        }),
        { status: 400 },
      ),
    );

    await service.receive(command);

    expect(create).toHaveBeenCalledTimes(1);
    expect(template).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith({
      event: 'Employee assignment WhatsApp send did not submit',
      intentId: 'employee-intent',
      state: 'FAILED',
      code: 'META_132005',
    });
    const warningLog = JSON.stringify(warn.mock.calls);
    expect(warningLog).not.toContain(privateDetail);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("state = 'SENDING' AND lease_token = $3"),
      [
        scope.companyId,
        'employee-intent',
        expect.any(String),
        'FAILED',
        null,
        'META_132005',
      ],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('attempt_count'),
      [
        scope.companyId,
        'sender-confirmation',
        'SUBMITTED',
        'wamid.fixture',
        null,
      ],
    );
  });

  it('does not dispatch assignment notifications if the task transaction fails after enqueue', async () => {
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';
    const fetchMock = mockAssignmentTransport();
    const failure = new Error('fixture confirmation write failed');
    const execute = query.getMockImplementation();
    query.mockImplementation((sql, parameters) =>
      sql.includes('"purpose":"TASK_CREATED"')
        ? Promise.reject(failure)
        : execute(sql, parameters),
    );

    await expect(service.receive(command)).rejects.toThrow(failure);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("'employee-assignment:'"),
      expect.arrayContaining([scope.companyId, [assignmentId], actor.id]),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(template).not.toHaveBeenCalled();
  });

  it('keeps the existing test notification path for an unverified registered Supervisor', async () => {
    configureUnverifiedSupervisor();
    delete process.env.WHATSAPP_TASK_NOTIFICATION_TEST_SUPERVISOR;
    await openWindow();
    await service.receive(command);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('SELECT c.name FROM public.companies'),
      [
        scope.companyId,
        'Paras',
        actor.id,
        actor.role,
        actor.auth_version,
        command.number,
      ],
    );
    expect(resolveTestAssignee).toHaveBeenCalledTimes(1);
    expect(resolveAssignee).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(template).toHaveBeenCalledWith(
      recipient,
      assignmentValues,
      description,
    );
  });

  it('still rejects the configured number if the registered roster number has changed', async () => {
    configureUnverifiedSupervisor();
    registeredSenderPhone = '+919000006666';
    await openWindow();
    await service.receive(command);
    expect(resolveTestAssignee).not.toHaveBeenCalled();
    expect(template).not.toHaveBeenCalled();
  });

  it('resolves an unverified Supervisor by registered number without the test override', async () => {
    configureUnverifiedSupervisor();
    delete process.env.WHATSAPP_TASK_NOTIFICATION_TEST_SUPERVISOR;
    await openWindow();
    await service.receive(command);
    expect(resolveTestAssignee).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(template).toHaveBeenCalledTimes(1);
  });

  it('records Meta rejection for the test notification without creating a task', async () => {
    await openWindow();
    template.mockResolvedValue({ state: 'FAILED', code: 'META_190' });
    await service.receive(command);
    expect(create).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('attempt_count'),
      [scope.companyId, 'notification', 'FAILED', null, 'META_190'],
    );
  });

  it('records a failed confirmation separately from a normal task when the flag is off', async () => {
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';
    send.mockResolvedValue({ state: 'FAILED', code: 'META_190' });
    await service.receive(command);
    expect(create).toHaveBeenCalledTimes(1);
    expect(resolveAssignee).toHaveBeenCalledTimes(1);
    expect(resolveTestAssignee).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('attempt_count'),
      [scope.companyId, 'sender-confirmation', 'FAILED', null, 'META_190'],
    );
  });

  it.each([
    [
      'missing window',
      undefined,
      command.channel,
      'RECIPIENT_WINDOW_NOT_RECORDED',
    ],
    [
      'expired window',
      now - 86_400_000,
      command.channel,
      'RECIPIENT_WINDOW_EXPIRED',
    ],
    [
      'different channel',
      now,
      'other-channel',
      'RECIPIENT_WINDOW_NOT_RECORDED',
    ],
  ])('skips Meta for a %s', async (_label, timestamp, channel, reason) => {
    if (timestamp !== undefined) await openWindow(timestamp, channel);
    await service.receive(command);
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(template).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      'WhatsApp notification test recipient employee FAILED (' + reason + ')',
    );
  });

  it('reports recipient-specific permission failures', async () => {
    await openWindow();
    template.mockResolvedValue({ state: 'FAILED', code: 'META_200' });
    await service.receive(command);
    expect(warn).toHaveBeenCalledWith(
      'WhatsApp notification test recipient employee FAILED (META_200)',
    );
  });

  it('does not notify on a Supervisor-to-Supervisor assignment', async () => {
    configureUnverifiedSupervisor();
    recipientIsSupervisor = true;
    recipientVerified = false;
    await openWindow();
    await service.receive(command);
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(template).not.toHaveBeenCalled();
  });

  it('does not notify outside the Supervisor’s managed departments', async () => {
    configureUnverifiedSupervisor();
    recipientVerified = false;
    managedDepartments = ['other-department'];
    await openWindow();
    await service.receive(command);
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(template).not.toHaveBeenCalled();
  });

  it('does not allow Employee task creation or assignee notifications', async () => {
    actor.role = 'EMPLOYEE';
    await openWindow();
    await service.receive(command);
    expect(create).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      command.number,
      'Your role cannot create tasks.',
    );
    expect(template).not.toHaveBeenCalled();
  });

  it('does not send without database-backed sender authorization', async () => {
    await openWindow();
    const failure = new Error('Database unavailable');
    database.mockRejectedValue(failure);
    await expect(service.receive(command)).rejects.toMatchObject({
      status: 500,
    });
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ branch: 'sender', stage: 'findSender' }),
    );
    expect(template).not.toHaveBeenCalled();
  });

  it('does not send when the database fails during recipient resolution', async () => {
    await openWindow();
    const failure = new Error('Database unavailable');
    const execute = query.getMockImplementation();
    query.mockImplementation((sql, parameters) =>
      sql.includes('FROM public.subcategories')
        ? Promise.reject(failure)
        : execute(sql, parameters),
    );
    await expect(service.receive(command)).rejects.toMatchObject({
      status: 500,
    });
    expect(send).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'notification',
        stage: 'resolvePlacement',
      }),
    );
    expect(template).not.toHaveBeenCalled();
  });

  it('routes Admin to the test notification resolver after an unverified employee says Hi', async () => {
    recipientVerified = false;
    await openWindow();
    await service.receive(command);
    expect(resolveTestAssignee).toHaveBeenCalledTimes(1);
    expect(resolveAssignee).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(template).toHaveBeenCalledWith(
      recipient,
      assignmentValues,
      description,
    );
    const [recorded] = log.mock.calls.find(
      ([entry]) =>
        entry?.event === 'WhatsApp notification test inbound window recorded',
    );
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'WhatsApp notification test recipient window checked',
        tracker: recorded.tracker,
        windowReference: recorded.windowReference,
        state: 'RECIPIENT_WINDOW_OPEN',
      }),
    );
    expect(warn).not.toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'notification',
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain(recipient);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'WhatsApp outbound submitted',
        id: 'wamid.template',
        attemptId: 'notification',
        purpose: 'TASK_NOTIFICATION_TEST',
        state: 'SUBMITTED',
      }),
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('attempt_count'),
      [scope.companyId, 'notification', 'SUBMITTED', 'wamid.template', null],
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('restores the employee 5030 window after restarting before Admin 9898 sends TASK', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'tms-wa-window-'));
    const cacheFile = join(directory, 'windows.json');
    recipientVerified = false;
    try {
      service = createService(cacheFile);
      await openWindow();
      const cached = readFileSync(cacheFile, 'utf8');
      expect(cached).not.toContain(recipient);
      expect(cached).not.toContain(command.channel);

      service = createService(cacheFile);
      await service.receive(command);
      expect(template).toHaveBeenCalledTimes(1);
      expect(template).toHaveBeenCalledWith(
        recipient,
        assignmentValues,
        description,
      );
      expect(create).not.toHaveBeenCalled();

      const snapshot = JSON.parse(readFileSync(cacheFile, 'utf8'));
      writeFileSync(cacheFile, JSON.stringify({ ...snapshot, data: '[]' }));
      service = createService(cacheFile);
      await service.receive({ ...command, messageId: 'tampered-window' });
      expect(template).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        'Ignored invalid WhatsApp notification test window cache',
      );
    } finally {
      rmSync(cacheFile, { force: true });
      rmdirSync(directory);
    }
  });

  it.each<
    [
      string,
      { timestamp?: number; channel?: string; number?: string } | undefined,
    ]
  >([
    ['no inbound message', undefined],
    ['an expired window', { timestamp: now - 86_400_000 }],
    ['a window on another channel', { channel: 'other-channel' }],
    [
      'a different number with the same last four digits',
      { number: '+919900005030' },
    ],
  ])(
    'rejects an unverified recipient with %s before the claim',
    async (_label, window) => {
      recipientVerified = false;
      if (window)
        await openWindow(window.timestamp, window.channel, window.number);
      await service.receive(command);
      expect(resolveAssignee).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          branch: 'notification',
          stage: 'TaskService.resolveWhatsAppTestNotificationAssignee',
          status: 400,
          assigneeReasons: [
            [
              'WHATSAPP_UNVERIFIED',
              window?.timestamp === undefined
                ? 'RECIPIENT_WINDOW_NOT_RECORDED'
                : 'RECIPIENT_WINDOW_EXPIRED',
            ],
          ],
        }),
      );
      expect(query).not.toHaveBeenCalledWith(
        expect.stringContaining('TASK_NOTIFICATION_TEST'),
        expect.anything(),
      );
      expect(create).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(template).not.toHaveBeenCalled();
    },
  );

  it.each<[string, boolean]>([
    ['unverified', false],
    ['verified', true],
  ])(
    'creates a task for an active assignee with a configured %s WhatsApp number',
    async (_verification, verified) => {
      recipientVerified = verified;
      process.env.NODE_ENV = 'production';

      await service.receive(command);

      expect(resolveAssignee).toHaveBeenCalledTimes(1);
      expect(resolveTestAssignee).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledTimes(1);
      expect(template).not.toHaveBeenCalled();
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining("'employee-assignment:'"),
        expect.arrayContaining([scope.companyId, [assignmentId], actor.id]),
      );

      const lookup = query.mock.calls.find(
        ([sql]) =>
          sql.includes('FROM public.employees e') &&
          sql.includes('ORDER BY lower(e.name)'),
      );
      expect(lookup?.[0]).toContain('WHERE e.company_id = $1');
      expect(lookup?.[0]).toContain('e.is_active OR EXISTS');
      expect(lookup?.[0]).toContain('m.is_active');
      expect(lookup?.[0]).toContain('u.is_active');
      expect(lookup?.[0]).toContain('e.whatsapp_number IS NOT NULL');
      expect(lookup?.[0]).not.toContain(
        'AND e.whatsapp_verified_at IS NOT NULL',
      );
      expect(lookup?.[0]).toContain('public.employee_departments p');
      expect(lookup?.[1]).toEqual([
        scope.companyId,
        'dispatch',
        null,
        null,
        'Recipient',
      ]);
    },
  );

  it.each<
    [
      string,
      { active?: boolean; inDepartment?: boolean; hasWhatsAppNumber?: boolean },
    ]
  >([
    ['inactive', { active: false }],
    ['outside the selected department', { inDepartment: false }],
    ['without a configured WhatsApp number', { hasWhatsAppNumber: false }],
  ])('rejects an assignee who is %s', async (_reason, eligibility) => {
    process.env.NODE_ENV = 'production';
    recipientActive = eligibility.active ?? true;
    recipientInDepartment = eligibility.inDepartment ?? true;
    recipientHasWhatsAppNumber = eligibility.hasWhatsAppNumber ?? true;

    await service.receive(command);

    expect(resolveAssignee).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalledWith(
      expect.stringMatching(/'(employee|supervisor)-assignment:'/),
      expect.anything(),
    );
    expect(template).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      command.number,
      'Choose an active assignee in this department with a WhatsApp number.',
    );
  });

  it('rejects a TASK company that does not match the authenticated sender company', async () => {
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';
    registeredCompanyName = 'Another company';

    await service.receive(command);

    expect(resolveAssignee).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalledWith(
      expect.stringMatching(/'(employee|supervisor)-assignment:'/),
      expect.anything(),
    );
    expect(template).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      command.number,
      'Company access unavailable. Check the company name and your registered WhatsApp number.',
    );
  });

  it('rejects a Supervisor TASK outside their managed departments before enqueue', async () => {
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';
    actor.role = 'SUPERVISOR';
    managedDepartments = ['other-department'];

    await service.receive(command);

    expect(send).toHaveBeenCalledWith(
      command.number,
      'Choose a department in your supervised scope.',
    );
    expect(create).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalledWith(
      expect.stringMatching(/'(employee|supervisor)-assignment:'/),
      expect.anything(),
    );
    expect(template).not.toHaveBeenCalled();
  });

  it('reports notification claim SQLSTATE and constraint without logging parameters or raw errors', async () => {
    await openWindow();
    const privateDetail = 'private database detail';
    const error = new QueryFailedError(
      'private statement',
      [recipient],
      Object.assign(new Error(privateDetail), {
        code: '23514',
        table: 'whatsapp_messages',
        constraint: 'ck_wa_peer_number',
      }),
    );
    const execute = query.getMockImplementation();
    query.mockImplementation((sql, parameters) =>
      sql.includes('TASK_NOTIFICATION_TEST')
        ? Promise.reject(error)
        : execute(sql, parameters),
    );
    await expect(service.receive(command)).rejects.toMatchObject({
      status: 500,
      message: 'WhatsApp notification test failed.',
    });
    expect(create).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'notification',
        stage: 'prepareTestNotification.insertClaim',
        databaseCode: '23514',
        table: 'whatsapp_messages',
        constraint: 'ck_wa_peer_number',
      }),
    );
    const logs = JSON.stringify(warn.mock.calls);
    expect(logs).not.toContain(recipient);
    expect(logs).not.toContain(privateDetail);
    expect(logs).not.toContain('private statement');
    expect(send).not.toHaveBeenCalled();
    expect(template).not.toHaveBeenCalled();
  });

  it('uses the shared assignment outbox in production even when the test flag is set', async () => {
    process.env.NODE_ENV = 'production';
    await service.receive(command);
    expect(template).not.toHaveBeenCalled();
    expect(resolveTestAssignee).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("'employee-assignment:'"),
      expect.arrayContaining([scope.companyId, [assignmentId], actor.id]),
    );
  });

  it('creates one assignment and one notification intent for concurrent duplicate inbound TASK events', async () => {
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'false';
    const fetchMock = mockAssignmentTransport();

    await Promise.all([service.receive(command), service.receive(command)]);

    expect(create).toHaveBeenCalledTimes(1);
    expect(
      query.mock.calls.filter(([sql]) =>
        sql.includes("'employee-assignment:'"),
      ),
    ).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(template).not.toHaveBeenCalled();
  });

  it('claims an outbound test notification only once per webhook message', async () => {
    await openWindow();
    await Promise.all([service.receive(command), service.receive(command)]);
    expect(template).toHaveBeenCalledTimes(1);
  });
});
