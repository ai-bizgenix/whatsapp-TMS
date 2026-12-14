import { Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import type { DataSource, EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import { TaskService } from '../task/task.service';
import { EmployeeAssignmentNotifications } from './employee-assignment-notifications.service';
import { MetaWhatsappClient } from './meta-whatsapp.client';
import { WhatsAppNotificationWindowTracker } from './notification-window-tracker';
import { SupervisorAssignmentNotifications } from './supervisor-assignment-notifications.service';
import { WhatsAppCommandRouterService } from './whatsapp-command-router.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { WhatsAppDashboardService } from './whatsapp-dashboard.service';
import type { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import type { WhatsAppDashboardNavigationService } from './whatsapp-dashboard-navigation.service';
import type { WhatsAppSupervisorActionsService } from './whatsapp-supervisor-actions.service';
import type { WhatsAppSupervisorWindowService } from './whatsapp-supervisor-window.service';
import { WhatsAppTaskService } from './whatsapp-task.service';
import { WhatsAppController } from './whatsapp.controller';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('validated WhatsApp command dispatch', () => {
  const original = process.env;
  const secret = 'fixture-signature-secret';
  const number = '+919000000001';
  const userId = '00000000-0000-4000-8000-000000000001';
  const companyId = '00000000-0000-4000-8000-000000000002';
  const employeeId = '00000000-0000-4000-8000-000000000003';
  const departmentId = '00000000-0000-4000-8000-000000000004';
  const assignmentId = '00000000-0000-4000-8000-000000000005';
  const recipient = {
    id: employeeId,
    name: 'Recipient',
    phone: '+919000000002',
  };
  const taskBody = [
    'TASK',
    '',
    'Company: Company',
    'Subcategory: Store',
    'Department: Sales',
    'Title: Pack',
    'Assign To: Recipient',
    'Due Date: 02-12-2026',
    'Description: ALL TASKS is text in this task',
  ].join('\n');
  let controller: WhatsAppController;
  let router: WhatsAppCommandRouterService;
  let receive: jest.Mock;
  let receiveSupervisorAction: jest.Mock;
  let recordWindow: jest.Mock;
  let resolve: jest.SpyInstance;
  let companies: jest.SpyInstance;
  let log: jest.SpyInstance;

  function send(
    body: string,
    message: Record<string, unknown> = {},
    options: {
      channel?: string;
      field?: string;
      badSignature?: boolean;
      missingSignature?: boolean;
      missingRawBody?: boolean;
      omitMessages?: boolean;
      statuses?: unknown[];
    } = {},
  ) {
    const callback = {
      entry: [
        {
          changes: [
            {
              field: options.field ?? 'messages',
              value: {
                metadata: { phone_number_id: options.channel ?? '123456' },
                statuses: options.statuses,
                messages: options.omitMessages
                  ? undefined
                  : [
                      {
                        type: 'text',
                        id: 'wamid.inbound',
                        from: number.slice(1),
                        timestamp: String(Math.floor(Date.now() / 1000)),
                        text: { body },
                        ...message,
                      },
                    ],
              },
            },
          ],
        },
      ],
    };
    const rawBody = Buffer.from(JSON.stringify(callback));
    const signature =
      'sha256=' +
      (options.badSignature
        ? '0'.repeat(64)
        : createHmac('sha256', secret).update(rawBody).digest('hex'));
    return controller.receive(
      {
        rawBody: options.missingRawBody ? undefined : rawBody,
      } as unknown as Request,
      options.missingSignature ? undefined : signature,
      callback,
    );
  }

  beforeEach(() => {
    process.env = {
      NODE_ENV: 'production',
      WHATSAPP_APP_SECRET: secret,
      WHATSAPP_PHONE_NUMBER_ID: '123456',
      WHATSAPP_TEAM_USER_IDS: userId,
    };
    const core = new CoreService();
    const access = new WhatsAppDashboardAccessService(core);
    const dashboard = new WhatsAppDashboardService(
      access,
      new TaskService(core),
    );
    resolve = jest.spyOn(access, 'resolve').mockResolvedValue({
      actor: {
        id: userId,
        role: 'ADMIN',
        display_name: 'Sender',
        email: 'fixture@example.test',
        auth_version: 1,
      },
      memberships: [{ companyId, companyName: 'Company', employeeId: null }],
    });
    companies = jest.spyOn(dashboard, 'companies').mockResolvedValue([]);
    router = new WhatsAppCommandRouterService(access, dashboard);
    receive = jest.fn().mockResolvedValue(undefined);
    receiveSupervisorAction = jest.fn().mockResolvedValue(undefined);
    recordWindow = jest.fn().mockResolvedValue(undefined);
    controller = new WhatsAppController(
      { receive } as unknown as WhatsAppTaskService,
      router,
      { deliver: jest.fn() } as unknown as WhatsAppDashboardReplyService,
      {
        text: jest.fn().mockResolvedValue(false),
        interactive: jest.fn(),
      } as unknown as WhatsAppDashboardNavigationService,
      {
        receive: receiveSupervisorAction,
      } as unknown as WhatsAppSupervisorActionsService,
      { record: recordWindow } as unknown as WhatsAppSupervisorWindowService,
    );
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = original;
    jest.restoreAllMocks();
  });

  it('sends original structured TASK bodies to the existing handler unchanged', async () => {
    await expect(send(taskBody)).resolves.toEqual({ received: true });
    expect(receive).toHaveBeenCalledWith(
      expect.objectContaining({
        body: taskBody,
        number,
        channel: '123456',
        messageId: 'wamid.inbound',
      }),
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(companies).not.toHaveBeenCalled();
    expect(recordWindow).toHaveBeenCalledWith({
      number,
      channel: '123456',
      messageId: 'wamid.inbound',
      timestamp: expect.any(Number),
    });
    expect(receive.mock.invocationCallOrder[0]).toBeLessThan(
      recordWindow.mock.invocationCallOrder[0],
    );
  });

  it.each([
    'ALL TASKS',
    'ALL TASKS 02 DEC 2026',
    'PENDING TASKS',
    'COMPLETED TASKS',
    'NEXT',
    'PREVIOUS',
    'BACK',
    'ALL TASKS tomorrow',
    'NEXT 2',
  ])('never forwards dashboard input %s to task creation', async (body) => {
    await expect(send(body)).resolves.toEqual({ received: true });
    expect(receive).not.toHaveBeenCalled();
  });

  it('preserves unknown text processing, including the existing Hi/test-window path', async () => {
    await send('Hi');
    expect(receive).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Hi' }),
    );
    expect(resolve).not.toHaveBeenCalled();
  });

  it('keeps the local notification diagnostic out of production window recording', async () => {
    process.env.NODE_ENV = 'development';
    process.env.WHATSAPP_TASK_NOTIFICATION_TEST_MODE = 'true';
    await send('Hi');
    expect(receive).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Hi' }),
    );
    expect(recordWindow).not.toHaveBeenCalled();
  });

  it('routes an employee list selection before recording its window evidence', async () => {
    const contextId = 'wamid.assignment';
    await send('', {
      type: 'interactive',
      interactive: { type: 'list_reply', list_reply: { id: 'st_employee' } },
      context: { id: contextId },
      text: undefined,
    });
    const event = {
      channel: '123456',
      messageId: 'wamid.inbound',
      number,
      timestamp: expect.any(Number),
    };
    expect(receiveSupervisorAction).toHaveBeenCalledWith({
      ...event,
      replyId: 'st_employee',
      contextId,
      replyType: 'list_reply',
    });
    expect(recordWindow).toHaveBeenCalledWith(event);
    expect(receiveSupervisorAction.mock.invocationCallOrder[0]).toBeLessThan(
      recordWindow.mock.invocationCallOrder[0],
    );
    expect(receive).not.toHaveBeenCalled();
  });

  it.each([
    'Hey',
    'Hello',
    'OK',
    'Please review the inventory at 4 pm.',
    '/schedule review',
    '🛠️✅',
    '9876543210',
  ])(
    'passes signed text %s to window evidence regardless of content',
    async (body) => {
      const timestamp = Math.floor(Date.now() / 1000) - 1;
      const messageId = 'wamid.text';
      await expect(
        send(body, { id: messageId, timestamp: String(timestamp) }),
      ).resolves.toEqual({ received: true });
      expect(recordWindow).toHaveBeenCalledTimes(1);
      expect(recordWindow).toHaveBeenCalledWith({
        number,
        channel: '123456',
        messageId,
        timestamp: timestamp * 1000,
      });
      expect(receive).toHaveBeenCalledWith(expect.objectContaining({ body }));
    },
  );

  it.each([
    { badSignature: true },
    { missingSignature: true },
    { missingRawBody: true },
  ])(
    'rejects invalid webhook authentication %j before either workflow',
    async (options) => {
      await expect(send('ALL TASKS', {}, options)).rejects.toMatchObject({
        status: 401,
      });
      expect(receive).not.toHaveBeenCalled();
      expect(resolve).not.toHaveBeenCalled();
      expect(recordWindow).not.toHaveBeenCalled();
    },
  );

  it.each([
    { id: '' },
    { from: '+919000000001' },
    { from: 'invalid' },
    { timestamp: 'invalid' },
  ])(
    'ignores invalid message envelopes before routing or recording: %j',
    async (override) => {
      await send('ALL TASKS', override);
      expect(receive).not.toHaveBeenCalled();
      expect(resolve).not.toHaveBeenCalled();
      expect(recordWindow).not.toHaveBeenCalled();
    },
  );

  it.each([
    { type: 'text', text: {} },
    {
      type: 'interactive',
      interactive: { type: 'button_reply', button_reply: { id: 'NEXT' } },
      context: { id: 'wamid.parent' },
    },
    { type: 'image', image: { id: 'fixture-media-id' } },
    { type: 'document', document: { id: 'fixture-media-id' } },
    { type: 'audio', audio: { id: 'fixture-media-id' } },
    { type: 'audio', audio: { id: 'fixture-media-id', voice: true } },
    { type: 'video', video: { id: 'fixture-media-id' } },
    { type: 'future-user-attachment' },
  ])(
    'records evidence for signed messages outside supported command types: %j',
    async (override) => {
      await send('', { text: undefined, ...override });
      expect(receive).not.toHaveBeenCalled();
      expect(resolve).not.toHaveBeenCalled();
      expect(recordWindow).toHaveBeenCalledTimes(1);
      expect(recordWindow).toHaveBeenCalledWith({
        number,
        channel: '123456',
        messageId: 'wamid.inbound',
        timestamp: expect.any(Number),
      });
    },
  );

  it('ignores the wrong channel and expired/future messages before routing', async () => {
    await send('ALL TASKS', {}, { channel: '654321' });
    await send('ALL TASKS', {
      timestamp: String(Math.floor(Date.now() / 1000) - 86400),
    });
    await send('ALL TASKS', {
      timestamp: String(Math.floor(Date.now() / 1000) + 120),
    });
    expect(receive).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(recordWindow).not.toHaveBeenCalled();
  });

  it('keeps command processing for slight provider clock skew without recording future evidence', async () => {
    await send('Hey', {
      timestamp: String(Math.floor(Date.now() / 1000) + 30),
    });
    expect(receive).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Hey' }),
    );
    expect(recordWindow).not.toHaveBeenCalled();
  });

  it('requires a WhatsApp provider message ID for evidence', async () => {
    await send('Hey', { id: 'client-message-id' });
    expect(recordWindow).not.toHaveBeenCalled();
  });

  it('does not record evidence from outbound message echoes', async () => {
    await send('Hey', {}, { field: 'smb_message_echoes' });
    expect(recordWindow).not.toHaveBeenCalled();
  });

  it.each(['system', 'edit', 'revoke'])(
    'does not record evidence from %s notifications about existing messages or accounts',
    async (type) => {
      await send('', { type, text: undefined });
      expect(recordWindow).not.toHaveBeenCalled();
    },
  );

  it.each(['sent', 'delivered', 'read'])(
    'does not pass outbound %s status to window evidence',
    async (status) => {
      await expect(
        send(
          '',
          {},
          {
            omitMessages: true,
            statuses: [
              {
                id: 'wamid.outbound',
                status,
                recipient_id: number.slice(1),
                timestamp: String(Math.floor(Date.now() / 1000)),
              },
            ],
          },
        ),
      ).resolves.toEqual({ received: true });
      expect(recordWindow).not.toHaveBeenCalled();
      expect(receive).not.toHaveBeenCalled();
    },
  );

  it('still logs delivery-status callbacks alongside dashboard messages', async () => {
    await send(
      'ALL TASKS',
      {},
      {
        statuses: [
          {
            id: 'wamid.outbound',
            status: 'delivered',
            recipient_id: number.slice(1),
            timestamp: '0',
          },
        ],
      },
    );
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'WhatsApp delivery status',
        status: 'delivered',
        id: 'wamid.outbound',
      }),
    );
    expect(companies).toHaveBeenCalled();
  });

  function legacyHandler({
    role = 'ADMIN',
    assigneeRole = 'EMPLOYEE',
    supervisedDepartments = [departmentId],
  }: {
    role?: Actor['role'];
    assigneeRole?: 'EMPLOYEE' | 'SUPERVISOR';
    supervisedDepartments?: string[];
  } = {}) {
    const actor: Actor = {
      id: userId,
      role,
      display_name: 'Sender',
      email: 'fixture@example.test',
      auth_version: 1,
    };
    const scope: WorkScope = {
      companyId,
      companyName: 'Company',
      employeeId: role === 'ADMIN' ? null : employeeId,
      ...(role === 'SUPERVISOR'
        ? { supervisorDepartmentIds: supervisedDepartments }
        : {}),
    };
    const seen = new Set<string>();
    const queued: string[] = [];
    const notification = {
      peerNumber: recipient.phone,
      title: 'Pack',
      assignedBy: actor.display_name,
      dueDate: '02-12-2026',
    };
    const query = jest.fn(async (sql: string, values: unknown[] = []) => {
      if (sql.includes('SELECT id, role, display_name')) return [actor];
      if (sql.includes('SELECT c.name FROM public.companies'))
        return values[0] === companyId && values[1] === 'Company'
          ? [{ name: 'Company' }]
          : [];
      if (sql.includes("VALUES ($1, $2, 'INBOUND', 'INBOUND_MESSAGE'")) {
        const key = String(values[2]);
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ id: 'inbound' }];
      }
      if (sql.includes('FROM public.subcategories'))
        return [
          {
            subcategory: 'Store',
            department_id: departmentId,
            department: 'Sales',
          },
        ];
      if (sql.includes('SELECT d.id FROM public.departments'))
        return [{ id: departmentId }];
      if (sql.startsWith('SELECT e.id AS "employeeId", e.name'))
        return [{ employeeId, name: 'Forward Candidate' }];
      if (sql.includes('SELECT e.id, e.name'))
        return values[0] === companyId && values[1] === departmentId
          ? [recipient]
          : [];
      if (sql.includes('TASK_CREATED')) return [{ id: 'confirmation' }];
      if (
        sql.includes("'employee-assignment:'") &&
        assigneeRole === 'EMPLOYEE'
      ) {
        queued.push('employee-assignment:' + assignmentId);
        return [{ id: 'employee-intent' }];
      }
      if (
        sql.includes("'supervisor-assignment:'") &&
        assigneeRole === 'SUPERVISOR'
      ) {
        queued.push('supervisor-assignment:' + assignmentId);
        return [{ id: 'supervisor-intent' }];
      }
      if (values[1] === 'employee-intent' && sql.includes('FOR UPDATE OF n'))
        return [
          {
            ...notification,
            state: 'QUEUED',
            storedChannel: '123456',
            employeeName: recipient.name,
            departmentId,
            recipientEligible: true,
          },
        ];
      if (values[1] === 'supervisor-intent' && sql.includes('WITH eligible AS'))
        return [
          {
            ...notification,
            taskId: 'created-task',
            departmentId,
            supervisorId: userId,
            authVersion: 1,
            windowExpiresAt: new Date(Date.now() + 60_000),
          },
        ];
      return [];
    });
    const manager = { query } as unknown as EntityManager;
    const core = new CoreService();
    const database = {
      transaction: async (read: (value: EntityManager) => Promise<unknown>) =>
        read(manager),
    } as DataSource;
    jest.spyOn(core, 'db').mockResolvedValue(database);
    jest.spyOn(core, 'membershipIds').mockResolvedValue([companyId]);
    jest
      .spyOn(core, 'scoped')
      .mockImplementation(async (_actor, _company, _owner, read) =>
        read(manager, scope),
      );
    const meta = new MetaWhatsappClient();
    const tasks = new TaskService(
      core,
      new SupervisorAssignmentNotifications(core, meta),
      new EmployeeAssignmentNotifications(core, meta),
    );
    const create = jest
      .spyOn(tasks, 'createInCompany')
      .mockImplementation(
        async (_manager, _actor, _scope, _input, _origin, enqueue) => {
          await enqueue?.([{ id: assignmentId }]);
          return { id: 'created-task', referenceId: 'TSK-ABC123' };
        },
      );
    const text = jest
      .spyOn(meta, 'sendText')
      .mockResolvedValue({ state: 'SUBMITTED', messageId: 'wamid.text' });
    const oldTemplate = jest
      .spyOn(meta, 'sendAssignment')
      .mockResolvedValue({ state: 'SUBMITTED', messageId: 'wamid.template' });
    process.env.WHATSAPP_GRAPH_API_TOKEN = 'test-token';
    process.env.WHATSAPP_GRAPH_API_VERSION = 'v24.0';
    const graph = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ messages: [{ id: 'wamid.assigned' }] })),
      );
    controller = new WhatsAppController(
      new WhatsAppTaskService(
        core,
        tasks,
        meta,
        new WhatsAppNotificationWindowTracker(null),
      ),
      router,
      { deliver: jest.fn() } as unknown as WhatsAppDashboardReplyService,
      {
        text: jest.fn().mockResolvedValue(false),
        interactive: jest.fn(),
      } as unknown as WhatsAppDashboardNavigationService,
    );
    return { create, text, oldTemplate, graph, queued, query };
  }

  it('creates one Employee assignment and template intent for duplicate signed TASK events', async () => {
    const { create, text, oldTemplate, graph, queued, query } = legacyHandler();
    await Promise.all([send(taskBody), send(taskBody)]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: userId }),
      expect.objectContaining({ companyId }),
      expect.objectContaining({
        title: 'Pack',
        description: 'ALL TASKS is text in this task',
        dueDate: '2026-12-02',
        departmentId,
        assignedEmployeeIds: [employeeId],
      }),
      'inbound',
      expect.any(Function),
    );
    expect(text).toHaveBeenCalledTimes(1);
    expect(text).toHaveBeenCalledWith(
      number,
      [
        'Task assigned successfully!',
        '',
        'Task: Pack',
        'Subcategory: Store',
        'Assigned To: Recipient',
        'Due Date: 02-12-2026',
        'Description: ALL TASKS is text in this task',
      ].join('\n'),
    );
    expect(queued).toEqual(['employee-assignment:' + assignmentId]);
    expect(oldTemplate).not.toHaveBeenCalled();
    expect(graph).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(graph.mock.calls[0]?.[1]?.body))).toEqual({
      messaging_product: 'whatsapp',
      to: recipient.phone.slice(1),
      type: 'template',
      template: {
        name: 'new_task_assigned',
        language: { code: 'en' },
        components: [
          {
            type: 'body',
            parameters: ['Recipient', 'Sender', 'Pack', '02-12-2026'].map(
              (value) => ({ type: 'text', text: value }),
            ),
          },
        ],
      },
    });
    expect(query.mock.calls).not.toEqual(
      expect.arrayContaining([
        [expect.stringContaining('"TASK_ASSIGNED"'), expect.anything()],
      ]),
    );
    expect(resolve).not.toHaveBeenCalled();
  });

  it('sends the employee list in the original Admin TASK notification to a Supervisor', async () => {
    const { graph, oldTemplate, queued } = legacyHandler({
      assigneeRole: 'SUPERVISOR',
    });
    await send(taskBody);

    expect(queued).toEqual(['supervisor-assignment:' + assignmentId]);
    expect(oldTemplate).not.toHaveBeenCalled();
    expect(graph).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(graph.mock.calls[0]?.[1]?.body))).toEqual({
      messaging_product: 'whatsapp',
      to: recipient.phone.slice(1),
      type: 'interactive',
      interactive: {
        type: 'list',
        body: {
          text: '*NEW TASK*\n*Task: Pack*\nAssigned by: Sender\nDue date: 02-12-2026',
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
    });
  });

  it('preserves Supervisor TASK assignment to an Employee in the supervised department', async () => {
    const { graph, oldTemplate, queued } = legacyHandler({
      role: 'SUPERVISOR',
    });
    await send(taskBody);

    expect(queued).toEqual(['employee-assignment:' + assignmentId]);
    expect(oldTemplate).not.toHaveBeenCalled();
    expect(graph).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(graph.mock.calls[0]?.[1]?.body))).toMatchObject({
      type: 'template',
      template: { name: 'new_task_assigned' },
    });
  });

  it('rejects TASK for a different company without creating a notification intent', async () => {
    const { create, text, queued } = legacyHandler();
    await send(taskBody.replace('Company: Company', 'Company: Other Company'));

    expect(create).not.toHaveBeenCalled();
    expect(queued).toEqual([]);
    expect(text).toHaveBeenCalledWith(
      number,
      'Company access unavailable. Check the company name and your registered WhatsApp number.',
    );
  });

  it('rejects Supervisor TASK outside the authorized department before creating an intent', async () => {
    const { create, text, queued } = legacyHandler({
      role: 'SUPERVISOR',
      supervisedDepartments: [],
    });
    await send(taskBody);

    expect(create).not.toHaveBeenCalled();
    expect(queued).toEqual([]);
    expect(text).toHaveBeenCalledWith(
      number,
      'Choose a department in your supervised scope.',
    );
  });

  it('allows Employee dashboard reads while the existing TASK handler still denies creation', async () => {
    const identity = await resolve.getMockImplementation()(number);
    resolve.mockResolvedValue({
      ...identity,
      actor: { ...identity.actor, role: 'EMPLOYEE' },
    });
    const { create, text, oldTemplate, queued } = legacyHandler({
      role: 'EMPLOYEE',
    });
    await send('ALL TASKS');
    expect(companies).toHaveBeenCalledTimes(3);
    expect(text).not.toHaveBeenCalled();
    expect(oldTemplate).not.toHaveBeenCalled();
    await send(taskBody);
    expect(create).not.toHaveBeenCalled();
    expect(oldTemplate).not.toHaveBeenCalled();
    expect(queued).toEqual([]);
    expect(text).toHaveBeenCalledWith(number, 'Your role cannot create tasks.');
  });

  it('preserves operational failure propagation without falling back to task creation', async () => {
    const error = new Error('Synthetic dashboard database failure');
    companies.mockRejectedValue(error);
    await expect(send('ALL TASKS')).rejects.toBe(error);
    expect(receive).not.toHaveBeenCalled();
  });
});
