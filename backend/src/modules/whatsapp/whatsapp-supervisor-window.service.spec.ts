import { Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import type { DataSource, EntityManager } from 'typeorm';
import { PostgresQueryRunner } from 'typeorm/driver/postgres/PostgresQueryRunner';
import { CoreService, type Actor } from '../core/core.service';
import { MetaWhatsappClient } from './meta-whatsapp.client';
import { SupervisorAssignmentNotifications } from './supervisor-assignment-notifications.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { WhatsAppSupervisorWindowService } from './whatsapp-supervisor-window.service';
import { WhatsAppController } from './whatsapp.controller';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const companyId = '00000000-0000-4000-8000-000000000001';
const employeeId = '00000000-0000-4000-8000-000000000002';
const evidenceId = '00000000-0000-4000-8000-000000000003';
const supervisorId = '00000000-0000-4000-8000-000000000004';
const otherCompanyId = '00000000-0000-4000-8000-000000000005';
const otherUserId = '00000000-0000-4000-8000-000000000006';
const channel = '123456789';
const phone = '+919000000001';
const now = new Date('2026-12-05T12:00:00Z');
const event = {
  channel,
  messageId: 'wamid.supervisor.greeting',
  number: phone,
  timestamp: now.getTime() - 1000,
};

function postgresUpdate(
  statement: string,
  values: unknown[],
  rows: { id: string }[],
) {
  const runner = Object.assign(
    Object.create(PostgresQueryRunner.prototype) as PostgresQueryRunner,
    {
      connect: async () => ({
        query: async () => ({ command: 'UPDATE', rows, rowCount: rows.length }),
      }),
      driver: { options: {}, connection: { logger: { logQuery: jest.fn() } } },
      broadcaster: {
        broadcast: async () => undefined,
        broadcastAfterQueryEvent: jest.fn(),
      },
    },
  );
  return runner.query(statement, values);
}

function fixture({
  role = 'SUPERVISOR',
  userActive = true,
  companyActive = true,
  membershipActive = true,
  employeeActive = true,
  registeredPhone = phone,
  ambiguousUser = false,
  multipleCompanies = false,
  scopeEmployeeId = employeeId,
  phoneAtWrite = phone,
  authVersionAtWrite = 1,
  shortcutRejection,
  amendmentUpdatesRow = true,
}: {
  role?: Actor['role'];
  userActive?: boolean;
  companyActive?: boolean;
  membershipActive?: boolean;
  employeeActive?: boolean;
  registeredPhone?: string;
  ambiguousUser?: boolean;
  multipleCompanies?: boolean;
  scopeEmployeeId?: string;
  phoneAtWrite?: string;
  authVersionAtWrite?: number;
  shortcutRejection?: { timestamp?: number; supervisorUserId?: string };
  amendmentUpdatesRow?: boolean;
} = {}) {
  const actor: Actor = {
    id: supervisorId,
    role,
    display_name: 'Supervisor recipient',
    email: 'supervisor@example.test',
    auth_version: 1,
  };
  const scope = {
    companyId,
    companyName: 'Fixture company',
    employeeId: role === 'ADMIN' ? null : employeeId,
  };
  const companies = multipleCompanies
    ? [companyId, otherCompanyId]
    : [companyId];
  const rejectionValues = shortcutRejection && [
    companyId,
    channel,
    event.messageId,
    phone,
    employeeId,
    new Date(shortcutRejection.timestamp ?? event.timestamp),
  ];
  let rejectionActor = shortcutRejection?.supervisorUserId ?? null;
  const matches = (row: unknown[], values: unknown[]) =>
    values.every((value, index) =>
      value instanceof Date
        ? value.getTime() === (row[index] as Date).getTime()
        : value === row[index],
    );
  const evidenceWrites: unknown[][] = [];
  let inTransaction = 0;
  const query = jest.fn(async (statement: string, values: unknown[] = []) => {
    if (statement.includes('SELECT id, role, display_name')) {
      if (!userActive) return [];
      return ambiguousUser ? [actor, { ...actor, id: otherUserId }] : [actor];
    }
    if (statement.includes('SELECT m.company_id')) {
      return membershipActive
        ? companies.map((company_id) => ({ company_id }))
        : [];
    }
    if (statement.includes('u.whatsapp_number = $5')) {
      return companyActive &&
        (role === 'ADMIN' || employeeActive) &&
        registeredPhone === values[4]
        ? [{ ...scope, companyId: values[0] }]
        : [];
    }
    if (statement.includes('u.is_shared_team_account')) {
      return [{ ...scope, employeeId: scopeEmployeeId }];
    }
    if (statement.includes('SELECT id FROM public.companies'))
      return companyActive ? [{ id: companyId }] : [];
    if (statement.includes('SELECT id FROM public.users'))
      return userActive &&
        values[0] === actor.id &&
        values[1] === actor.role &&
        values[2] === authVersionAtWrite
        ? [{ id: actor.id }]
        : [];
    if (statement.includes('SELECT id FROM public.employees'))
      return employeeActive && values[2] === phoneAtWrite
        ? [{ id: employeeId }]
        : [];
    if (statement.includes('FROM public.supervisor_departments')) return [];
    if (statement.includes('INSERT INTO public.whatsapp_messages')) {
      expect(inTransaction).toBeGreaterThan(0);
      const duplicate = [
        ...evidenceWrites,
        ...(rejectionValues ? [rejectionValues] : []),
      ].some((row) => row[1] === values[1] && row[2] === values[2]);
      if (duplicate || !values.includes(phoneAtWrite)) return [];
      evidenceWrites.push(values);
      return [{ id: evidenceId }];
    }
    if (statement.includes('FROM public.whatsapp_messages')) {
      if (rejectionValues && matches(rejectionValues, values))
        return [
          {
            id: evidenceId,
            purpose: 'TASK_SHORTCUT_REJECTION',
            supervisorUserId: rejectionActor,
          },
        ];
      const exactEvidence = evidenceWrites.some((row) => matches(row, values));
      return exactEvidence ? [{ id: evidenceId }] : [];
    }
    if (statement.includes('UPDATE public.whatsapp_messages')) {
      expect(inTransaction).toBeGreaterThan(0);
      if (
        amendmentUpdatesRow &&
        rejectionValues &&
        matches(rejectionValues, values.slice(0, 6)) &&
        !rejectionActor &&
        values[6] === supervisorId &&
        values[7] === 'TASK_SHORTCUT_REJECTION'
      ) {
        rejectionActor = supervisorId;
        return postgresUpdate(statement, values, [{ id: evidenceId }]);
      }
      return postgresUpdate(statement, values, []);
    }
    throw new Error(`Unexpected query: ${statement.trim().split('\n')[0]}`);
  });
  const manager = { query } as unknown as EntityManager;
  const database = {
    async transaction<T>(operation: (manager: EntityManager) => Promise<T>) {
      inTransaction++;
      try {
        return await operation(manager);
      } finally {
        inTransaction--;
      }
    },
  } as DataSource;
  const core = new CoreService();
  jest.spyOn(core, 'db').mockResolvedValue(database);
  const access = new WhatsAppDashboardAccessService(core);
  const notifications = new SupervisorAssignmentNotifications(
    core,
    new MetaWhatsappClient(),
  );
  const retry = jest
    .spyOn(notifications, 'retryWindowDeferred')
    .mockImplementation(async () => {
      expect(inTransaction).toBe(0);
    });
  return {
    actor,
    evidenceWrites,
    query,
    retry,
    service: new WhatsAppSupervisorWindowService(core, access, notifications),
  };
}

describe('Supervisor service-window evidence recording', () => {
  const environment = process.env;

  beforeEach(() => {
    process.env = {
      ...environment,
      WHATSAPP_PHONE_NUMBER_ID: channel,
      WHATSAPP_TEAM_USER_IDS: `${supervisorId},${otherUserId}`,
    };
    jest.useFakeTimers().setSystemTime(now);
  });

  afterEach(() => {
    process.env = environment;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('records trusted provider metadata and retries the committed evidence for the same Supervisor', async () => {
    const { actor, evidenceWrites, query, retry, service } = fixture();

    await service.record(event);

    const [statement, parameters] = query.mock.calls.find(([statement]) =>
      statement.includes('INSERT INTO public.whatsapp_messages'),
    )!;
    expect(statement).toContain("'INBOUND', 'INBOUND_MESSAGE', 'PROCESSED'");
    expect(statement).toContain('provider_message_id');
    expect(statement).toContain('inbound_event_key');
    expect(statement).toContain('provider_occurred_at');
    expect(statement).toContain('SUPERVISOR_SERVICE_WINDOW');
    expect(statement).toContain('supervisorUserId');
    expect(statement).toContain('$3, $3, e.whatsapp_number, $5, $6');
    expect(statement).toContain(
      'e.company_id = $1 AND e.id = $5 AND e.is_active AND e.whatsapp_number = $4',
    );
    expect(statement.match(/\$4\b/g)).toHaveLength(1);
    expect(parameters).toEqual([
      companyId,
      channel,
      event.messageId,
      phone,
      employeeId,
      new Date(event.timestamp),
      supervisorId,
    ]);
    expect(evidenceWrites).toHaveLength(1);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledWith(actor, companyId, evidenceId);
    expect(query.mock.calls.map(([statement]) => statement)).not.toContainEqual(
      expect.stringMatching(/INSERT INTO public\.(?:tasks|task_assignments)\b/),
    );
  });

  it('records signed media only when its sender matches the registered Supervisor', async () => {
    const { actor, evidenceWrites, retry, service } = fixture();
    const secret = 'fixture-signature-secret';
    process.env.NODE_ENV = 'production';
    process.env.WHATSAPP_APP_SECRET = secret;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const routes = [{}, {}, {}, {}, undefined, service];
    const controller = new WhatsAppController(
      ...(routes as unknown as ConstructorParameters<
        typeof WhatsAppController
      >),
    );
    const sendMedia = (from: string, id: string) => {
      const value = {
        metadata: { phone_number_id: channel },
        messages: [
          {
            from,
            id,
            timestamp: String(event.timestamp / 1000),
            type: 'image',
            image: { id: 'fixture-image' },
          },
        ],
      };
      const body = {
        entry: [{ changes: [{ field: 'messages', value }] }],
      };
      const rawBody = Buffer.from(JSON.stringify(body));
      const signature = createHmac('sha256', secret)
        .update(rawBody)
        .digest('hex');
      return controller.receive(
        { rawBody } as Request & { rawBody: Buffer },
        `sha256=${signature}`,
        body,
      );
    };

    await sendMedia(phone.slice(1), 'wamid.supervisor.image');
    await sendMedia('919000000008', 'wamid.unregistered.image');

    expect(evidenceWrites).toEqual([
      [
        companyId,
        channel,
        'wamid.supervisor.image',
        phone,
        employeeId,
        new Date(event.timestamp),
        supervisorId,
      ],
    ]);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledWith(actor, companyId, evidenceId);
  });

  it('deduplicates repeated provider events by channel and inbound event key', async () => {
    const { actor, evidenceWrites, query, retry, service } = fixture();

    await service.record(event);
    await service.record(event);

    const [statement] = query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO public.whatsapp_messages'),
    )!;
    expect(statement).toMatch(
      /ON CONFLICT\s*\(provider_channel_id, inbound_event_key\)\s*WHERE direction = 'INBOUND'/,
    );
    expect(evidenceWrites).toHaveLength(1);
    expect(retry.mock.calls).toEqual([
      [actor, companyId, evidenceId],
      [actor, companyId, evidenceId],
    ]);
  });

  it('resumes a retry from committed evidence after retry discovery fails', async () => {
    const { actor, evidenceWrites, retry, service } = fixture();
    const failure = new Error('Retry discovery failed');
    retry.mockRejectedValueOnce(failure);

    await expect(service.record(event)).rejects.toThrow(failure);
    await service.record(event);

    expect(evidenceWrites).toHaveLength(1);
    expect(retry).toHaveBeenLastCalledWith(actor, companyId, evidenceId);
  });

  it('attaches signed Supervisor evidence to a shortcut rejection and reuses it on replay', async () => {
    const { actor, evidenceWrites, query, retry, service } = fixture({
      shortcutRejection: {},
    });

    await service.record(event);
    expect(retry.mock.calls).toEqual([[actor, companyId, evidenceId]]);
    await service.record(event);

    const amended = query.mock.calls.filter(([statement]) =>
      statement.includes('UPDATE public.whatsapp_messages'),
    );
    expect(amended).toHaveLength(1);
    const [[statement, values]] = amended;
    const index = query.mock.calls.indexOf(amended[0]);
    await expect(query.mock.results[index].value).resolves.toEqual([
      [{ id: evidenceId }],
      1,
    ]);
    expect(statement).toContain(
      'provider_message_id = $3 AND peer_number = $4 AND employee_id = $5',
    );
    expect(statement).toContain(
      "provider_occurred_at = $6 AND direction = 'INBOUND' AND state = 'PROCESSED'",
    );
    expect(statement).toContain(
      "AND kind IN ('INBOUND_MESSAGE', 'INBOUND_ACTION')",
    );
    expect(statement).toContain(
      "AND content->>'purpose' = $8 AND NOT (content ? 'supervisorUserId')",
    );
    expect(values).toEqual([
      companyId,
      channel,
      event.messageId,
      phone,
      employeeId,
      new Date(event.timestamp),
      actor.id,
      'TASK_SHORTCUT_REJECTION',
    ]);
    expect(evidenceWrites).toHaveLength(0);
    expect(retry.mock.calls).toEqual([
      [actor, companyId, evidenceId],
      [actor, companyId, evidenceId],
    ]);
  });

  it('does not retry if PostgreSQL reports that the amendment affected no rows', async () => {
    const { query, retry, service } = fixture({
      shortcutRejection: {},
      amendmentUpdatesRow: false,
    });

    await service.record(event);

    const index = query.mock.calls.findIndex(([statement]) =>
      statement.includes('UPDATE public.whatsapp_messages'),
    );
    expect(index).toBeGreaterThanOrEqual(0);
    await expect(query.mock.results[index].value).resolves.toEqual([[], 0]);
    expect(retry).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a changed phone',
      { shortcutRejection: {}, phoneAtWrite: '+919000000008' },
    ],
    [
      'a different timestamp',
      { shortcutRejection: { timestamp: event.timestamp - 1000 } },
    ],
    [
      'a different Supervisor',
      { shortcutRejection: { supervisorUserId: otherUserId } },
    ],
    [
      'a changed authentication version',
      { shortcutRejection: {}, authVersionAtWrite: 2 },
    ],
  ])(
    'keeps rejected shortcut evidence unmodified for %s',
    async (_label, options) => {
      const { query, retry, service } = fixture(options);

      await service.record(event);

      expect(
        query.mock.calls.some(([statement]) =>
          statement.includes('UPDATE public.whatsapp_messages'),
        ),
      ).toBe(false);
      expect(retry).not.toHaveBeenCalled();
    },
  );

  it('does not retry when the existing provider event has a different timestamp', async () => {
    const { evidenceWrites, query, retry, service } = fixture();

    await service.record(event);
    await service.record({ ...event, timestamp: event.timestamp + 1000 });

    expect(evidenceWrites).toHaveLength(1);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(query.mock.calls.at(-1)?.[0]).toContain('provider_occurred_at = $6');
  });

  it.each([
    ['another Meta channel', { channel: '123456780' }],
    ['an invalid provider ID', { messageId: 'client-message-id' }],
    ['an invalid phone', { number: '919000000001' }],
    ['expired evidence', { timestamp: now.getTime() - 86_400_000 }],
    ['a future timestamp', { timestamp: now.getTime() + 1000 }],
  ])('ignores %s without looking up a recipient', async (_label, change) => {
    const { query, retry, service } = fixture();

    await service.record({ ...event, ...change });

    expect(query).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
  });

  it.each([
    ['Admin', { role: 'ADMIN' as const }],
    ['Employee', { role: 'EMPLOYEE' as const }],
    ['inactive account', { userActive: false }],
    ['inactive company', { companyActive: false }],
    ['inactive membership', { membershipActive: false }],
    ['inactive Employee record', { employeeActive: false }],
    ['different phone', { registeredPhone: '+919000000008' }],
    ['ambiguous user', { ambiguousUser: true }],
    ['ambiguous company', { multipleCompanies: true }],
    ['changed Employee membership', { scopeEmployeeId: otherUserId }],
    ['changed registered phone', { phoneAtWrite: '+919000000008' }],
  ])('does not record evidence or retry for %s', async (_label, options) => {
    const { evidenceWrites, retry, service } = fixture(options);

    await service.record(event);

    expect(evidenceWrites).toHaveLength(0);
    expect(retry).not.toHaveBeenCalled();
  });
});
