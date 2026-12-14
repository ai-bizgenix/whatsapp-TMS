import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { Actor, CoreService, WorkScope } from '../core/core.service';
import type { TaskService } from '../task/task.service';
import type { MetaWhatsappClient, SendResult } from './meta-whatsapp.client';
import type { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { WhatsAppTaskShortcutExecutionService } from './whatsapp-task-shortcut-execution.service';
import {
  shortcutCommandPurpose,
  shortcutListPurpose,
  shortcutSelectionLifetime,
} from './whatsapp-task-shortcut-selection';
import type { WhatsAppTaskShortcutScopeService } from './whatsapp-task-shortcut.scope.service';
import type { WhatsAppTaskShortcutService } from './whatsapp-task-shortcut.service';
import type {
  ShortcutCode,
  ShortcutResolution,
} from './whatsapp-task-shortcut.types';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const channel = '10101';
const number = '+919000000101';
const now = Date.parse('2026-12-05T08:00:00Z');

type Message = {
  id: string;
  companyId: string;
  channel: string;
  number: string;
  state: string;
  employeeId: string | null;
  ownerUserId: string | null;
  relatedId: string | null;
  taskId: string | null;
  content: {
    purpose: string;
    status?: string;
    actor?: Record<string, unknown>;
    expiresAt?: number;
    intentKey?: string;
    draft?: { isImportant?: boolean };
    offers?: { id: string }[];
  };
  providerId?: string;
  timestamp?: number;
  inboundKey?: string;
  outboundKey?: string;
  leaseToken?: string;
  leaseUntil?: number;
  lastErrorCode?: string;
};
type State = {
  messages: Message[];
  tasks: { id: string; origin: string }[];
  notices: number;
};

function fixture(
  kind: 'EXACT_SINGLE' | 'EXACT_MULTIPLE' | 'FUZZY_SINGLE' | 'FUZZY_MULTIPLE',
  role: 'ADMIN' | 'SUPERVISOR' = 'ADMIN',
  code: ShortcutCode = 'PSA',
) {
  const actor: Actor = {
    id: uuid(1),
    role,
    auth_version: 7,
    display_name: 'Sender',
    email: 'sender@example.test',
  };
  const employeeId = role === 'SUPERVISOR' ? uuid(2) : null;
  const scope: WorkScope = {
    companyId: uuid(3),
    companyName: 'Company',
    employeeId,
    ...(employeeId ? { supervisorDepartmentIds: [uuid(4)] } : {}),
  };
  const placement = {
    companyId: scope.companyId,
    companyCode: code === 'AN' ? 'AN' : 'SAREES',
    departmentId: uuid(4),
    departmentName: 'Production',
    code,
    shopId: code === 'AN' ? null : uuid(5),
    shopCode: code === 'AN' ? null : code,
  };
  const candidates = Array.from(
    { length: kind.endsWith('_SINGLE') ? 1 : 2 },
    (_, index) => ({
      employeeId: uuid(20 + index),
      employeeRole: 'EMPLOYEE' as const,
      employeeName: `Amit ${index ? 'Verma' : 'Sharma'}`,
      placements: [placement],
      score: kind.startsWith('FUZZY') ? 0.92 : null,
    }),
  );
  const dueAt = code === 'AN' ? null : '2026-12-05T12:30:00.000Z';
  const dueDisplay = dueAt ? '5 Dec 2026, 6:00 PM' : null;
  const result = {
    kind,
    matchMethod: kind.startsWith('EXACT') ? 'EXACT' : 'FUZZY',
    candidates,
    actor: { userId: actor.id, role, authVersion: actor.auth_version },
    nameQuery: 'Amit',
    title: 'Pack sarees',
    dueAt,
    dueDisplay,
    isImportant: false,
  } as ShortcutResolution;
  const event = {
    messageId: 'wamid.command',
    channel,
    number,
    timestamp: now,
    body: 'PSA Amit TASK Pack sarees',
  };
  let state: State = { messages: [], tasks: [], notices: 0 };
  let serial = Promise.resolve();
  let idSequence = 100;
  const taskLinkCount = jest.fn(() => 1);
  const publishingProbe = jest.fn();

  function query(data: State, sql: string, values: unknown[]) {
    if (sql.includes('INSERT INTO public.whatsapp_messages')) {
      const inbound = sql.includes("'INBOUND', $3");
      const [companyId, channelId] = values as string[];
      const key = values[inbound ? 3 : 2] as string;
      if (
        data.messages.some((row) =>
          inbound
            ? row.channel === channelId && row.inboundKey === key
            : row.companyId === companyId && row.outboundKey === key,
        )
      )
        return [];
      const id = uuid(idSequence++);
      data.messages.push({
        id,
        companyId,
        channel: channelId,
        number: values[inbound ? 4 : 3] as string,
        employeeId: values[inbound ? 5 : 4] as string | null,
        ownerUserId: values[inbound ? 6 : 5] as string | null,
        relatedId: values[inbound ? 8 : 6] as string | null,
        state: inbound ? 'PROCESSED' : 'QUEUED',
        taskId: inbound ? null : (values[7] as string | null),
        content: JSON.parse(values[inbound ? 9 : 8] as string),
        ...(inbound
          ? {
              inboundKey: key,
              providerId: key,
              timestamp: (values[7] as Date).getTime(),
            }
          : { outboundKey: key }),
      });
      return [{ id }];
    }
    if (sql.includes('LEFT JOIN public.whatsapp_messages reply')) {
      const [channelId, key, number, timestamp, purposes] = values as [
        string,
        string,
        string,
        Date,
        string[],
      ];
      const found = data.messages.find(
        (m) =>
          m.channel === channelId &&
          m.inboundKey === key &&
          m.number === number &&
          m.timestamp === timestamp.getTime() &&
          purposes.includes(m.content.purpose),
      );
      if (!found) return [];
      const reply = data.messages.find(
        (row) =>
          row.relatedId === found.id &&
          ['QUEUED', 'SENDING'].includes(row.state),
      );
      return [
        {
          companyId: found.companyId,
          deliveryId: reply?.id ?? null,
          taskId: found.taskId,
          actor: found.content.actor,
        },
      ];
    }
    if (sql.includes('FOR UPDATE OF src')) {
      const [
        companyId,
        id,
        channelId,
        number,
        purpose,
        contextId,
        listPurpose,
      ] = values;
      const origin = data.messages.find(
        (m) =>
          m.id === id &&
          m.companyId === companyId &&
          m.channel === channelId &&
          m.number === number &&
          m.content.purpose === purpose,
      );
      const menu = data.messages.find(
        (m) =>
          m.relatedId === id &&
          m.companyId === companyId &&
          m.channel === channelId &&
          m.number === number &&
          m.providerId === contextId &&
          m.content.purpose === listPurpose &&
          m.state === 'SUBMITTED',
      );
      return origin && menu ? [origin] : [];
    }
    if (sql.includes('related_message_id AS "commandId"')) {
      const [channelId, providerId, number, purpose] = values;
      const menu = data.messages.find(
        (m) =>
          m.channel === channelId &&
          m.providerId === providerId &&
          m.number === number &&
          m.content.purpose === purpose &&
          m.state === 'SUBMITTED',
      );
      return menu ? [{ ...menu, commandId: menu.relatedId }] : [];
    }
    if (sql.includes(') AS publishing')) {
      const [
        companies,
        channel,
        number,
        purpose,
        expected,
        requested,
        clock,
        menuPurpose,
      ] = values as [
        string[],
        string,
        string,
        string,
        string,
        string,
        number,
        string,
      ];
      const actor = JSON.parse(expected);
      const [{ id }] = JSON.parse(requested);
      const publishing = data.messages.some(
        (src) =>
          companies.includes(src.companyId) &&
          src.channel === channel &&
          src.number === number &&
          src.content.purpose === purpose &&
          src.taskId === null &&
          src.content.status === 'PENDING' &&
          (src.content.expiresAt ?? 0) > clock &&
          src.content.offers?.some((row) => row.id === id) &&
          Object.entries(actor).every(
            ([key, value]) => src.content.actor?.[key] === value,
          ) &&
          data.messages.some(
            (menu) =>
              menu.relatedId === src.id &&
              menu.content.purpose === menuPurpose &&
              menu.state === 'SENDING' &&
              !menu.providerId &&
              (menu.leaseUntil ?? 0) > clock,
          ),
      );
      publishingProbe(publishing);
      return [{ publishing }];
    }
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.includes('WITH replaced AS')) {
      const [
        company,
        channel,
        number,
        currentId,
        purpose,
        key,
        actor,
        clock,
        menuPurpose,
      ] = values;
      const ids = new Set<string>();
      for (const src of data.messages) {
        if (
          src.companyId === company &&
          src.channel === channel &&
          src.number === number &&
          src.id !== currentId &&
          src.taskId === null &&
          src.content.purpose === purpose &&
          src.content.intentKey === key &&
          JSON.stringify(src.content.actor) === actor &&
          src.content.status === 'PENDING' &&
          (src.content.expiresAt ?? 0) > (clock as number)
        ) {
          src.content.status = 'SUPERSEDED';
          ids.add(src.id);
        }
      }
      const menus = data.messages.filter(
        (menu) =>
          menu.companyId === company &&
          ids.has(menu.relatedId) &&
          menu.state === 'QUEUED' &&
          menu.content.purpose === menuPurpose,
      );
      for (const menu of menus) menu.state = 'SUPPRESSED';
      return [[], menus.length];
    }
    const [companyId, id] = values;
    const row = data.messages.find(
      (item) => item.companyId === companyId && item.id === id,
    );
    if (sql.includes('SET task_id = $3')) {
      if (!row || row.taskId !== null || taskLinkCount() !== 1) return [[], 0];
      row.taskId = values[2] as string;
      row.content.status = 'CONSUMED';
      return [[{ id }], 1];
    }
    if (sql.includes('SEND_LEASE_EXPIRED')) return [];
    if (sql.includes("SET state = 'SENDING'")) {
      if (
        !row ||
        row.state !== 'QUEUED' ||
        row.channel !== values[2] ||
        row.number !== values[3]
      )
        return [[], 0];
      row.state = 'SENDING';
      row.leaseToken = values[5] as string;
      row.leaseUntil = Date.now() + 60_000;
      return [[{ content: row.content }], 1];
    }
    if (sql.includes('AND lease_token = $3')) {
      if (row?.leaseToken === values[2]) {
        row.state = values[3] as string;
        row.providerId = values[4] as string;
        row.lastErrorCode = values[5] as string;
        row.leaseToken = undefined;
      }
      return [];
    }
    throw new Error('Unexpected shortcut SQL');
  }

  function transaction<T>(
    work: (manager: EntityManager & { fixtureState: State }) => Promise<T>,
  ): Promise<T> {
    const next = serial.then(async () => {
      const snapshot = structuredClone(state);
      const manager = {
        query: async (sql: string, values: unknown[]) =>
          query(snapshot, sql, values),
        fixtureState: snapshot,
      } as unknown as EntityManager & { fixtureState: State };
      const result = await work(manager);
      state = snapshot;
      return result;
    });
    serial = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  const db = {
    transaction,
    query: (sql: string, values: unknown[]) =>
      transaction((manager) => manager.query(sql, values)),
  };
  const access = {
    resolve: jest.fn(async () => ({
      actor,
      memberships: [{ companyId: scope.companyId, employeeId }],
    })),
    requireLockedBinding: jest.fn(),
    scoped: jest.fn((_number, _companyId, read) =>
      transaction((manager) => read(manager, scope, actor)),
    ),
  };
  const resolver = { resolve: jest.fn().mockResolvedValue(result) };
  const rosterRows = candidates.map((candidate) => ({
    ...candidate,
    placement,
  }));
  const scopeService = {
    lockedRecipient: jest.fn().mockResolvedValue({ name: 'Current Name' }),
    placements: jest
      .fn()
      .mockResolvedValue({ available: true, placements: [placement] }),
    roster: jest.fn().mockResolvedValue({ complete: true, rows: rosterRows }),
    maskedRecipientPhones: jest
      .fn()
      .mockResolvedValue(
        new Map(
          candidates.map(({ employeeId }, index) => [
            employeeId,
            `+91 XXXXX 4000${index}`,
          ]),
        ),
      ),
  };
  const tasks = {
    resumeWhatsAppAssignmentNotifications: jest.fn(),
    writeWithAssignmentNotifications: jest.fn((_actor, _companyId, write) =>
      transaction((manager) =>
        write(manager, scope, async () => {
          manager.fixtureState.notices++;
        }),
      ),
    ),
    createInCompany: jest.fn(
      async (
        manager: EntityManager & { fixtureState: State },
        _actor,
        _scope,
        _body,
        origin: string,
        enqueue: () => Promise<void>,
      ) => {
        const id = uuid(idSequence++);
        manager.fixtureState.tasks.push({ id, origin });
        await enqueue();
        return { id, referenceId: 'REF' };
      },
    ),
  };
  const meta = {
    sendInteractive: jest.fn(
      async (): Promise<SendResult> => ({
        state: 'SUBMITTED',
        messageId: 'wamid.menu',
      }),
    ),
    sendText: jest.fn(
      async (): Promise<SendResult> => ({
        state: 'SUBMITTED',
        messageId: 'wamid.text.' + idSequence++,
      }),
    ),
  };
  const service = new WhatsAppTaskShortcutExecutionService(
    { db: async () => db } as unknown as CoreService,
    access as unknown as WhatsAppDashboardAccessService,
    resolver as unknown as WhatsAppTaskShortcutService,
    scopeService as unknown as WhatsAppTaskShortcutScopeService,
    tasks as unknown as TaskService,
    meta as unknown as MetaWhatsappClient,
  );
  const commands = () =>
    state.messages.filter(
      ({ content }) => content.purpose === shortcutCommandPurpose,
    );
  const command = () => commands()[0];
  const createReply = (
    index = 1,
    messageId = 'wamid.select',
    origin = command(),
    contextId = 'wamid.menu',
  ) => {
    const offers = origin.content.offers;
    return {
      ...event,
      messageId,
      replyId: offers[index].id,
      contextId,
      timestamp: Date.now(),
    };
  };
  return {
    service,
    event,
    actor,
    access,
    resolver,
    tasks,
    meta,
    scopeService,
    result,
    placement,
    command,
    commands,
    createReply,
    taskLinkCount,
    publishingProbe,
    state: () => state,
  };
}

function deferred<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

async function holdMenu(f: ReturnType<typeof fixture>) {
  const started = deferred<void>();
  const result = deferred<SendResult>();
  f.meta.sendInteractive.mockImplementationOnce(() => {
    started.resolve();
    return result.promise;
  });
  const sent = f.service.receive(f.event);
  await started.promise;
  return {
    sent,
    accept: () =>
      result.resolve({ state: 'SUBMITTED', messageId: 'wamid.menu' }),
  };
}

describe('WhatsApp shortcut transactional execution', () => {
  const savedChannel = process.env.WHATSAPP_PHONE_NUMBER_ID;
  beforeEach(() => {
    process.env.WHATSAPP_PHONE_NUMBER_ID = channel;
    jest.spyOn(Date, 'now').mockReturnValue(now);
  });
  afterEach(() => {
    if (savedChannel === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    else process.env.WHATSAPP_PHONE_NUMBER_ID = savedChannel;
    jest.restoreAllMocks();
  });

  it.each([
    ['EXACT_SINGLE', 'ADMIN', 'AN', 'Not set', false],
    ['FUZZY_SINGLE', 'SUPERVISOR', 'PSA', '5 Dec 2026, 6:00 PM', true],
  ] as const)(
    'creates a dated or nullable task once using the shared writer for %s',
    async (kind, role, code, expectedDeadline, isImportant) => {
      const f = fixture(kind, role, code);
      f.result.isImportant = isImportant;
      if (isImportant) f.event.body = 'PSA Amit TASK [Important] Pack sarees';
      await f.service.receive(f.event);
      await f.service.receive(f.event);
      expect(f.tasks.createInCompany).toHaveBeenCalledTimes(1);
      expect(f.tasks.createInCompany).toHaveBeenCalledWith(
        expect.anything(),
        f.actor,
        expect.anything(),
        {
          title: 'Pack sarees',
          dueDate: f.result.dueAt,
          isImportant,
          shopId: f.placement.shopId,
          departmentId: f.placement.departmentId,
          assignedEmployeeIds: [f.result.candidates[0].employeeId],
        },
        f.command().id,
        expect.any(Function),
      );
      expect(f.command()).toMatchObject({
        taskId: f.state().tasks[0].id,
        content: { status: 'CONSUMED' },
      });
      expect(f.state().notices).toBe(1);
      expect(f.meta.sendInteractive).not.toHaveBeenCalled();
      expect(f.meta.sendText).toHaveBeenCalledTimes(1);
      expect(f.meta.sendText).toHaveBeenCalledWith(
        number,
        `Task assigned to Current Name.\nTask: Pack sarees\nDue date: ${expectedDeadline}`,
      );
    },
  );

  it.each(['EXACT_MULTIPLE', 'FUZZY_MULTIPLE'] as const)(
    'selects the offered UUID for %s without another name resolution',
    async (kind) => {
      const f = fixture(kind, 'SUPERVISOR');
      f.result.dueDisplay = '5 Dec 2026, 18:00 (Asia/Kolkata)';
      await f.service.receive(f.event);
      expect(
        f
          .state()
          .messages.find(
            ({ content }) => content.purpose === shortcutListPurpose,
          ),
      ).toMatchObject({
        relatedId: f.command().id,
        state: 'SUBMITTED',
        providerId: 'wamid.menu',
      });
      const selected = f.createReply();
      await f.service.select(selected);
      await f.service.select(selected);
      expect(f.tasks.createInCompany).toHaveBeenCalledTimes(1);
      expect(f.tasks.createInCompany.mock.calls[0][3]).toMatchObject({
        assignedEmployeeIds: [f.result.candidates[1].employeeId],
      });
      expect(f.tasks.createInCompany.mock.calls[0][4]).toBe(f.command().id);
      expect(f.scopeService.lockedRecipient.mock.calls[0][4]).toBe(
        f.result.candidates[1].employeeId,
      );
      expect(f.resolver.resolve).toHaveBeenCalledTimes(1);
      expect(f.state().notices).toBe(1);
      expect(f.meta.sendText).toHaveBeenCalledWith(
        number,
        'Task assigned to Current Name.\nTask: Pack sarees\nDue date: 5 Dec 2026, 6:00 PM',
      );
    },
  );

  it.each(['marked', 'older'] as const)(
    'uses the stored importance for a %s pending selection',
    async (draftType) => {
      const f = fixture('EXACT_MULTIPLE');
      const isImportant = draftType === 'marked';
      f.result.isImportant = isImportant;
      if (isImportant) f.event.body = 'PSA Amit TASK [Important] Pack sarees';

      await f.service.receive(f.event);
      const stored = f.command().content.draft;
      expect(stored).toMatchObject({ isImportant });
      if (draftType === 'older') delete stored.isImportant;

      await f.service.select(f.createReply());
      expect(f.tasks.createInCompany).toHaveBeenCalledTimes(1);
      expect(f.tasks.createInCompany.mock.calls[0][3]).toMatchObject({
        isImportant,
      });
    },
  );

  it.each(['row', 'sender', 'channel', 'context'] as const)(
    'rejects the wrong %s without consuming the command',
    async (field) => {
      const f = fixture('EXACT_MULTIPLE');
      await f.service.receive(f.event);
      const reply = f.createReply();
      const wrong = {
        row: { replyId: 'tsc_invalid' },
        sender: { number: '+919000000009' },
        channel: { channel: '999' },
        context: { contextId: 'wamid.other' },
      };
      await f.service.select({ ...reply, ...wrong[field] });
      expect(f.tasks.createInCompany).not.toHaveBeenCalled();
      expect(f.command().content.status).toBe('PENDING');
      expect(f.state().tasks).toHaveLength(0);
    },
  );

  it('gives a fresh reply an expiry response after the durable menu expires', async () => {
    const f = fixture('EXACT_MULTIPLE');
    await f.service.receive(f.event);
    jest.mocked(Date.now).mockReturnValue(now + shortcutSelectionLifetime);
    await f.service.select(f.createReply());
    expect(f.tasks.createInCompany).not.toHaveBeenCalled();
    expect(f.meta.sendText).toHaveBeenCalledWith(
      number,
      expect.stringContaining('expired'),
    );
  });

  it.each(['revoked', 'version', 'company binding', 'recipient'] as const)(
    'rejects a changed %s before assignment',
    async (change) => {
      const f = fixture('EXACT_MULTIPLE', 'SUPERVISOR');
      await f.service.receive(f.event);
      if (change === 'revoked')
        f.access.resolve.mockRejectedValue(new ForbiddenException());
      if (change === 'version') f.actor.auth_version++;
      if (change === 'company binding')
        f.access.requireLockedBinding.mockRejectedValue(
          new ForbiddenException(),
        );
      if (change === 'recipient')
        f.scopeService.lockedRecipient.mockResolvedValue(undefined);
      await f.service.select(f.createReply());
      expect(f.tasks.createInCompany).not.toHaveBeenCalled();
      expect(f.command().content.status).toBe('PENDING');
      expect(f.meta.sendText).toHaveBeenCalledTimes(1);
    },
  );

  it('uses the locked origin to allow one task across concurrent taps', async () => {
    const f = fixture('EXACT_MULTIPLE');
    await f.service.receive(f.event);
    await Promise.all([
      f.service.select(f.createReply(0)),
      f.service.select(f.createReply(1, 'wamid.second')),
    ]);
    expect(f.state().tasks).toHaveLength(1);
    expect(f.state().notices).toBe(1);
    expect(f.meta.sendText).toHaveBeenCalledWith(
      number,
      expect.stringContaining('already been assigned'),
    );
  });

  it('rolls back the action and keeps the original menu available after a task write fails', async () => {
    const f = fixture('EXACT_MULTIPLE');
    await f.service.receive(f.event);
    f.tasks.createInCompany.mockRejectedValueOnce(
      new Error('database error detail'),
    );
    await f.service.select(f.createReply());
    expect(f.state().tasks).toHaveLength(0);
    expect(f.command().content.status).toBe('PENDING');
    expect(f.meta.sendText).toHaveBeenCalledWith(
      number,
      'The task could not be created. Please try again.',
    );
    await f.service.select(f.createReply(1, 'wamid.retry'));
    expect(f.state().tasks).toHaveLength(1);
  });

  it('rolls back the task, notice and selection when the source link affects zero rows', async () => {
    const f = fixture('EXACT_MULTIPLE');
    await f.service.receive(f.event);
    f.taskLinkCount.mockReturnValueOnce(0);
    await f.service.select(f.createReply());
    expect(f.tasks.createInCompany).toHaveBeenCalledTimes(1);
    expect(f.state().tasks).toHaveLength(0);
    expect(f.state().notices).toBe(0);
    expect(f.command()).toMatchObject({
      taskId: null,
      content: { status: 'PENDING' },
    });
    await f.service.select(f.createReply(1, 'wamid.link-retry'));
    expect(f.state().tasks).toHaveLength(1);
    expect(f.state().notices).toBe(1);
    expect(f.command().content.status).toBe('CONSUMED');
  });

  it('waits briefly for the exact provider context before accepting an early tap', async () => {
    const f = fixture('EXACT_MULTIPLE');
    const sending = await holdMenu(f);
    const sawPublishing = deferred<boolean>();
    f.publishingProbe.mockImplementationOnce(sawPublishing.resolve);
    const tap = f.service.select(f.createReply());
    expect(await sawPublishing.promise).toBe(true);
    expect(f.state().tasks).toHaveLength(0);
    sending.accept();
    await Promise.all([sending.sent, tap]);
    expect(f.state().tasks).toHaveLength(1);
    expect(f.command().content.status).toBe('CONSUMED');
  });

  it('leaves an early tap unacknowledged past the short wait and accepts its signed redelivery', async () => {
    const f = fixture('EXACT_MULTIPLE');
    const sending = await holdMenu(f);
    const tap = f.createReply();
    await expect(f.service.select(tap)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(
      f.state().messages.some((row) => row.inboundKey === tap.messageId),
    ).toBe(false);
    expect(f.meta.sendText).not.toHaveBeenCalled();
    expect(f.tasks.createInCompany).not.toHaveBeenCalled();
    sending.accept();
    await sending.sent;
    await f.service.select(tap);
    await f.service.select(tap);
    expect(f.state().tasks).toHaveLength(1);
  });

  it('rejects a wrong provider context carried by an early tap after publication', async () => {
    const f = fixture('EXACT_MULTIPLE');
    const sending = await holdMenu(f);
    const sawPublishing = deferred<boolean>();
    f.publishingProbe.mockImplementationOnce(sawPublishing.resolve);
    const tap = f.service.select({
      ...f.createReply(),
      contextId: 'wamid.other',
    });
    expect(await sawPublishing.promise).toBe(true);
    sending.accept();
    await Promise.all([sending.sent, tap]);
    expect(f.state().tasks).toHaveLength(0);
    expect(f.meta.sendText).toHaveBeenCalledWith(
      number,
      expect.stringContaining('unavailable'),
    );
  });

  it('does not defer a guessed token or an expired selection even during publication', async () => {
    const f = fixture('EXACT_MULTIPLE');
    const sending = await holdMenu(f);
    await f.service.select({ ...f.createReply(), replyId: 'tsc_unoffered' });
    expect(f.publishingProbe).toHaveBeenLastCalledWith(false);
    jest.mocked(Date.now).mockReturnValue(now + shortcutSelectionLifetime);
    await f.service.select(f.createReply(1, 'wamid.expired-early'));
    expect(f.publishingProbe).toHaveBeenLastCalledWith(false);
    expect(f.state().tasks).toHaveLength(0);
    sending.accept();
    await sending.sent;
    await f.service.select(f.createReply(1, 'wamid.expired-published'));
    expect(f.tasks.createInCompany).not.toHaveBeenCalled();
    expect(f.meta.sendText).toHaveBeenCalledWith(
      number,
      expect.stringContaining('expired'),
    );
  });

  it('supersedes an active list on an exact new command without replacing it on provider replay', async () => {
    const f = fixture('EXACT_MULTIPLE');
    await f.service.receive(f.event);
    const stale = f.createReply();
    f.meta.sendInteractive.mockResolvedValueOnce({
      state: 'SUBMITTED',
      messageId: 'wamid.fresh-menu',
    });
    await f.service.receive({ ...f.event, messageId: 'wamid.fresh-command' });
    await f.service.receive(f.event);
    expect(f.commands().map(({ content }) => content.status)).toEqual([
      'SUPERSEDED',
      'PENDING',
    ]);
    await f.service.select(stale);
    expect(f.meta.sendText).toHaveBeenCalledWith(
      number,
      expect.stringContaining('newer shortcut replaced'),
    );
    expect(f.state().tasks).toHaveLength(0);
    await f.service.select(
      f.createReply(1, 'wamid.fresh-tap', f.commands()[1], 'wamid.fresh-menu'),
    );
    expect(f.state().tasks).toEqual([
      { id: expect.any(String), origin: f.commands()[1].id },
    ]);
  });

  it('keeps two intents with the same command text but different resolved deadlines distinct', async () => {
    const f = fixture('EXACT_MULTIPLE');
    await f.service.receive(f.event);
    f.resolver.resolve.mockResolvedValueOnce({
      ...f.result,
      dueAt: '2026-12-06T12:30:00.000Z',
    });
    f.meta.sendInteractive.mockResolvedValueOnce({
      state: 'SUBMITTED',
      messageId: 'wamid.other-menu',
    });
    await f.service.receive({ ...f.event, messageId: 'wamid.other-command' });
    expect(f.commands().map(({ content }) => content.status)).toEqual([
      'PENDING',
      'PENDING',
    ]);
    await f.service.select(f.createReply());
    await f.service.select(
      f.createReply(1, 'wamid.other-tap', f.commands()[1], 'wamid.other-menu'),
    );
    expect(f.state().tasks.map(({ origin }) => origin)).toEqual(
      f.commands().map(({ id }) => id),
    );
  });

  it('keeps only one pending list when two exact new commands race', async () => {
    const f = fixture('EXACT_MULTIPLE');
    f.meta.sendInteractive.mockResolvedValueOnce({
      state: 'SUBMITTED',
      messageId: 'wamid.menu-1',
    });
    f.meta.sendInteractive.mockResolvedValueOnce({
      state: 'SUBMITTED',
      messageId: 'wamid.menu-2',
    });
    await Promise.all([
      f.service.receive(f.event),
      f.service.receive({ ...f.event, messageId: 'wamid.same-intent' }),
    ]);
    expect(
      f
        .commands()
        .map(({ content }) => content.status)
        .sort(),
    ).toEqual(['PENDING', 'SUPERSEDED']);
    expect(f.state().tasks).toHaveLength(0);
  });

  it('retires an exact previous menu if a fresh command now has one eligible match', async () => {
    const f = fixture('EXACT_MULTIPLE');
    await f.service.receive(f.event);
    f.resolver.resolve.mockResolvedValueOnce({
      ...f.result,
      kind: 'EXACT_SINGLE',
      candidates: f.result.candidates.slice(0, 1),
    });
    await f.service.receive({ ...f.event, messageId: 'wamid.now-unique' });
    await f.service.select(f.createReply());
    expect(f.commands().map(({ content }) => content.status)).toEqual([
      'SUPERSEDED',
      'CONSUMED',
    ]);
    expect(f.state().tasks).toHaveLength(1);
  });

  it('allows a fresh identical command after the previous command already created a task', async () => {
    const f = fixture('EXACT_SINGLE');
    await f.service.receive(f.event);
    await f.service.receive({ ...f.event, messageId: 'wamid.second-task' });
    expect(f.state().tasks.map(({ origin }) => origin)).toEqual(
      f.commands().map(({ id }) => id),
    );
    expect(f.state().tasks).toHaveLength(2);
  });

  it('does not resend a menu whose provider outcome is uncertain', async () => {
    const f = fixture('EXACT_MULTIPLE');
    f.meta.sendInteractive.mockRejectedValueOnce(new Error('timeout'));
    await f.service.receive(f.event);
    await f.service.receive(f.event);
    expect(f.meta.sendInteractive).toHaveBeenCalledTimes(1);
    expect(
      f
        .state()
        .messages.find(({ content }) => content.purpose === shortcutListPurpose)
        .state,
    ).toBe('UNCERTAIN');
    expect(f.state().tasks).toHaveLength(0);
  });

  it('recovers recipient notification dispatch on original command replay without creating another task', async () => {
    const f = fixture('EXACT_SINGLE');
    const writer =
      f.tasks.writeWithAssignmentNotifications.getMockImplementation();
    f.tasks.writeWithAssignmentNotifications.mockImplementationOnce(
      async (...args) => {
        await writer(...args);
        throw new Error('interrupted after commit');
      },
    );
    await f.service.receive(f.event);
    expect(f.state().tasks).toHaveLength(1);
    expect(f.tasks.resumeWhatsAppAssignmentNotifications).toHaveBeenCalledWith(
      f.actor,
      f.placement.companyId,
      f.command().taskId,
    );
    expect(f.meta.sendText).toHaveBeenCalledTimes(1);
    expect(f.meta.sendText).toHaveBeenCalledWith(
      number,
      expect.stringContaining('Task assigned'),
    );
  });

  it('does not display a candidate who left the roster before the menu was staged', async () => {
    const f = fixture('EXACT_MULTIPLE');
    f.scopeService.roster.mockResolvedValueOnce({ complete: true, rows: [] });
    await f.service.receive(f.event);
    expect(f.meta.sendInteractive).not.toHaveBeenCalled();
    expect(f.meta.sendText).toHaveBeenCalledWith(
      number,
      expect.stringContaining('roster changed'),
    );
    expect(f.state().tasks).toHaveLength(0);
  });

  it('does not send a staged menu if its authorized placement is revoked before delivery', async () => {
    const f = fixture('EXACT_MULTIPLE', 'SUPERVISOR');
    f.scopeService.placements
      .mockResolvedValueOnce({ available: true, placements: [f.placement] })
      .mockResolvedValueOnce({ available: true, placements: [] });
    await f.service.receive(f.event);
    expect(f.meta.sendInteractive).not.toHaveBeenCalled();
    expect(
      f
        .state()
        .messages.find(({ content }) => content.purpose === shortcutListPurpose)
        .state,
    ).toBe('FAILED');
  });

  it('records a pre-send revalidation error as FAILED without attempting to send', async () => {
    const f = fixture('EXACT_MULTIPLE');
    f.access.scoped.mockRejectedValueOnce(
      new Error('placement read unavailable'),
    );
    await f.service.receive(f.event);
    expect(f.meta.sendInteractive).not.toHaveBeenCalled();
    expect(
      f
        .state()
        .messages.find(
          ({ content }) => content.purpose === shortcutListPurpose,
        ),
    ).toMatchObject({
      state: 'FAILED',
      lastErrorCode: 'SHORTCUT_REPLY_CHECK_FAILED',
    });
  });

  it('preserves a definite provider failure', async () => {
    const f = fixture('EXACT_MULTIPLE');
    f.meta.sendInteractive.mockResolvedValueOnce({
      state: 'FAILED',
      code: 'META_REJECTED',
    });
    await f.service.receive(f.event);
    expect(f.meta.sendInteractive).toHaveBeenCalledTimes(1);
    expect(
      f
        .state()
        .messages.find(
          ({ content }) => content.purpose === shortcutListPurpose,
        ),
    ).toMatchObject({
      state: 'FAILED',
      lastErrorCode: 'META_REJECTED',
    });
  });
});
