import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { SendResult } from './meta-whatsapp.client';
import { CoreService, type Actor } from '../core/core.service';
import { TaskService } from '../task/task.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import {
  WhatsAppDashboardService,
  type DashboardTask,
} from './whatsapp-dashboard.service';
import { WhatsAppDashboardMessageService } from './whatsapp-dashboard-message.service';
import { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import { MetaWhatsappClient } from './meta-whatsapp.client';
import { WhatsAppCommandRouterService } from './whatsapp-command-router.service';
import { WhatsAppDashboardSessionStore } from './whatsapp-dashboard-session.store';
import { WhatsAppDashboardNavigationViewService } from './whatsapp-dashboard-navigation-view.service';
import {
  WhatsAppDashboardNavigationService,
  type WhatsAppDashboardInteraction,
} from './whatsapp-dashboard-navigation.service';
import {
  dashboardSessionMs,
  dashboardEventStaleMs,
  type DashboardEventClaim,
  dashboardOptionPattern,
  type DashboardIdentity,
  type DashboardSession,
  type DashboardContext,
  type DashboardOffer,
  type DashboardAction,
  type DashboardTokenScope,
} from './dashboard-session';
import type {
  WhatsAppInboundText,
  WhatsAppRoutingResult,
} from './whatsapp-command-router.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

// In-memory model of the durable store protocol.
class SharedSessionModel {
  progress = async (
    who: DashboardIdentity,
    event: string,
    parts: number,
    claim: DashboardEventClaim,
  ) => {
    const row = this.events.get(who.key + event);
    if (row?.token === claim.token && row.state === 'SENDING')
      row.parts = Math.max(row.parts ?? 0, parts);
  };
  sessions = new Map<string, DashboardSession>();
  events = new Map<
    string,
    {
      state: string;
      parts?: number;
      code?: string;
      token: string;
      claimedAt: number;
      sessionVersion: number | null;
    }
  >();
  private generation = 0;
  available = async () => true;
  claim = async (who: DashboardIdentity, event: string) => {
    const key = who.key + event;
    let row = this.events.get(key);
    if (
      row &&
      ((row.parts ?? 0) !== 0 ||
        Date.now() - row.claimedAt < dashboardEventStaleMs ||
        !(
          (row.state === 'PROCESSING' && row.sessionVersion === null) ||
          (row.state === 'PREPARED' && row.sessionVersion > 0)
        ))
    )
      return undefined;
    if (!row) {
      row = {
        state: 'PROCESSING',
        token: '',
        claimedAt: 0,
        sessionVersion: null,
      };
      this.events.set(key, row);
    }
    row.token = String(++this.generation);
    row.claimedAt = Date.now();
    return { token: row.token, preparedVersion: row.sessionVersion };
  };
  load = async (who: DashboardIdentity) => {
    const session = this.sessions.get(who.key);
    return session
      ? structuredClone({
          ...session,
          expired: session.expiresAt.valueOf() <= Date.now(),
        })
      : undefined;
  };
  commit = async (
    who: DashboardIdentity,
    event: string,
    version: number,
    context: DashboardContext,
    offers: DashboardOffer[],
    reset: boolean,
    claim: DashboardEventClaim,
    tokenScope?: DashboardTokenScope,
  ) => {
    const row = this.events.get(who.key + event);
    if (
      row?.token !== claim.token ||
      row.sessionVersion !== claim.preparedVersion ||
      !['PROCESSING', 'PREPARED'].includes(row.state)
    )
      return undefined;
    const current = this.sessions.get(who.key);
    const samePredecessor =
      reset &&
      tokenScope &&
      current?.tokenScope?.key === tokenScope.key &&
      current.tokenScope.generation === tokenScope.generation - 1;
    if (
      ((current?.version ?? 0) !== version && !samePredecessor) ||
      (!reset &&
        (!current ||
          current.expiresAt.valueOf() <= Date.now() ||
          current.role !== who.role ||
          current.authVersion !== who.authVersion))
    )
      return undefined;
    const next = (current?.version ?? 0) + 1;
    this.sessions.set(
      who.key,
      structuredClone({
        version: next,
        context,
        offers,
        tokenScope,
        role: who.role,
        authVersion: who.authVersion,
        expired: false,
        expiresAt:
          claim.preparedVersion === null
            ? new Date(Date.now() + dashboardSessionMs)
            : current.expiresAt,
      }),
    );
    row.state = 'PREPARED';
    row.sessionVersion = next;
    return next;
  };
  sending = async (
    who: DashboardIdentity,
    event: string,
    claim: DashboardEventClaim,
  ) => {
    const row = this.events.get(who.key + event);
    if (
      row?.token !== claim.token ||
      !['PROCESSING', 'PREPARED', 'REJECTED'].includes(row.state)
    )
      return false;
    row.state = 'SENDING';
    return true;
  };
  offered = async (
    who: DashboardIdentity,
    version: number,
    tokens: string[],
    messageId: string,
  ) => {
    const session = this.sessions.get(who.key);
    if (session?.version === version)
      for (const option of session.offers)
        if (tokens.includes(option.token)) option.messageId = messageId;
  };
  outcome = async (
    who: DashboardIdentity,
    event: string,
    state: string,
    parts: number,
    claim: DashboardEventClaim,
    code?: string,
  ) => {
    const row = this.events.get(who.key + event);
    if (
      row?.token === claim.token &&
      ['PROCESSING', 'PREPARED', 'SENDING', 'REJECTED'].includes(row.state)
    ) {
      row.state = state;
      row.parts = Math.max(row.parts ?? 0, parts);
      row.code = code;
    }
  };
}

describe('persistent dashboard navigation protocol', () => {
  const c1 = '00000000-0000-4000-8000-000000000001';
  const c2 = '00000000-0000-4000-8000-000000000002';
  const sub = '00000000-0000-4000-8000-000000000003';
  const dept = '00000000-0000-4000-8000-000000000004';
  const user = '00000000-0000-4000-8000-000000000005';
  const employee = '00000000-0000-4000-8000-000000000006';
  const firstTask = '00000000-0000-4000-8000-000000000010';
  const number = '+919000000001';
  const date = '2026-12-02';
  const replaced =
    'This dashboard has been replaced by a newer request. Please use the latest dashboard message.';
  let actor: Actor;
  let memberships: {
    companyId: string;
    companyName: string;
    employeeId: string | null;
  }[];
  let backing: SharedSessionModel;
  let access: WhatsAppDashboardAccessService;
  let queries: WhatsAppDashboardService;
  let engine: WhatsAppDashboardNavigationService;
  let replies: WhatsAppDashboardReplyService;
  let sent: (string | object)[];
  let list: jest.SpyInstance;
  let detail: jest.SpyInstance;
  let serial: number;
  let tasks: DashboardTask[];

  const counts = { total: 12, pending: 6, inProgress: 4, completed: 2 };
  const event = (
    body = 'ALL TASKS',
    messageId?: string,
  ): WhatsAppInboundText => ({
    number,
    channel: '123456',
    timestamp: Date.now(),
    messageId: messageId ?? 'wamid.event' + ++serial,
    body,
  });
  const route = (): WhatsAppRoutingResult => ({
    kind: 'dashboard',
    command: 'ALL TASKS',
    date,
    status: 'ALL',
    sender: { number, userId: actor.id, role: actor.role, memberships },
    views: [],
  });
  const session = () => [...backing.sessions.values()][0];
  const option = (type: DashboardAction['type'], index = 0) =>
    session().offers.filter((o) => o.action.type === type)[index];
  const click = (
    offer: DashboardOffer,
    overrides: Partial<WhatsAppDashboardInteraction> = {},
  ) =>
    engine.interactive({
      ...event(''),
      replyId: offer.token,
      contextId: offer.messageId,
      replyType: ['BACK', 'NEXT', 'PREVIOUS'].includes(offer.action.type)
        ? 'button_reply'
        : 'list_reply',
      ...overrides,
    });

  function createEngine() {
    return new WhatsAppDashboardNavigationService(
      access,
      backing as unknown as WhatsAppDashboardSessionStore,
      new WhatsAppDashboardNavigationViewService(
        queries,
        new WhatsAppDashboardMessageService(),
      ),
      new WhatsAppDashboardMessageService(),
      replies,
    );
  }

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-01T12:00:00Z'));
    actor = {
      id: user,
      role: 'ADMIN',
      display_name: 'Sender',
      email: 'fixture@example.test',
      auth_version: 1,
    };
    memberships = [
      { companyId: c1, companyName: 'Company One', employeeId: null },
      { companyId: c2, companyName: 'Company Two', employeeId: null },
    ];
    backing = new SharedSessionModel();
    serial = 0;
    sent = [];
    const core = new CoreService();
    access = new WhatsAppDashboardAccessService(core);
    jest
      .spyOn(access, 'resolve')
      .mockImplementation(async () => ({ actor, memberships }));
    queries = new WhatsAppDashboardService(access, new TaskService(core));
    jest
      .spyOn(queries, 'companies')
      .mockImplementation(async (_number, filters) => {
        if (
          !filters?.view ||
          (actor.role === 'EMPLOYEE' &&
            !['FROM_ADMIN', 'FROM_SUPERVISOR', 'ALL_MY_TASKS'].includes(
              filters.view,
            ))
        )
          throw new ForbiddenException();
        return memberships.map((m) => ({
          companyId: m.companyId,
          companyName: m.companyName,
          ...counts,
        }));
      });
    jest
      .spyOn(queries, 'subcategories')
      .mockImplementation(async (_number, company) => {
        if (
          actor.role !== 'ADMIN' ||
          !memberships.some((m) => m.companyId === company)
        )
          throw new ForbiddenException();
        return [{ id: sub, name: 'Store B', ...counts }];
      });
    jest
      .spyOn(queries, 'departments')
      .mockImplementation(async (_number, company, parent) => {
        if (!memberships.some((m) => m.companyId === company) || parent !== sub)
          throw new ForbiddenException();
        return [{ id: dept, name: 'Sales', ...counts }];
      });
    jest
      .spyOn(queries, 'hierarchyPage')
      .mockImplementation(
        async (number, company, level, filters, requested = 1) => {
          const rows =
            level === 'SUBCATEGORIES'
              ? await queries.subcategories(number, company, filters)
              : await queries.departments(
                  number,
                  company,
                  filters.subcategoryId,
                  filters,
                );
          const page = Math.min(
            requested,
            Math.max(1, Math.ceil(rows.length / 5)),
          );
          return {
            items: rows.slice((page - 1) * 5, page * 5),
            total: rows.length,
            page,
            perPage: 5,
            parentName:
              level === 'DEPARTMENTS'
                ? filters.subcategoryId === null
                  ? 'Uncategorized'
                  : 'Store B'
                : undefined,
          };
        },
      );
    tasks = Array.from({ length: 12 }, (_, i) => ({
      id:
        i === 0
          ? firstTask
          : `00000000-0000-4000-8000-${String(i + 10).padStart(12, '0')}`,
      referenceId: `TSK-A${String(i).padStart(5, '0')}`,
      title: 'Task ' + i,
      description: 'Full instructions',
      status: 'IN_PROGRESS',
      companyId: c1,
      companyName: 'Company One',
      subcategoryId: sub,
      subcategoryName: 'Store B',
      departmentId: dept,
      departmentName: 'Sales',
      creatorId: 'different-creator',
      originalAssignerId: 'original',
      assignedEmployeeIds: [employee],
      assignments: [
        {
          assignmentId: 'assignment',
          employeeId: employee,
          employeeName: 'Employee',
          assignedById: actor.id,
          assignedByName: 'Actual assigner',
          assignedByRole: 'SUPERVISOR',
          status: 'IN_PROGRESS',
        },
      ],
      createdAt: new Date('2026-12-02T00:00:00Z'),
      dueDate: new Date('2026-12-03T00:00:00Z'),
    }));
    list = jest
      .spyOn(queries, 'cursorPage')
      .mockImplementation(
        async (_number, company, filters, page = 1, pagination) => {
          if (company && !memberships.some((m) => m.companyId === company))
            throw new ForbiddenException();
          const p = page;
          const anchors = pagination?.anchors ?? [null];
          const anchor = anchors[p - 1];
          const remaining = anchor
            ? tasks.filter((t) => t.id > anchor.id)
            : tasks;
          const selected = remaining.slice(0, 5);
          return {
            items: selected,
            pagination: {
              binding: 'a'.repeat(64),
              anchors,
              ...(remaining.length > 5
                ? {
                    next: {
                      time: '2026-12-02T00:00:00.000000Z',
                      id: selected.at(-1).id,
                    },
                  }
                : {}),
            },
            total: tasks.length,
            page: p,
            perPage: 5,
          };
        },
      );
    detail = jest
      .spyOn(queries, 'detail')
      .mockImplementation(async (_number, company, taskId) => {
        const task = tasks.find((t) => t.id === taskId);
        if (!memberships.some((m) => m.companyId === company) || !task)
          throw new NotFoundException();
        return task;
      });
    replies = new WhatsAppDashboardReplyService(
      new WhatsAppDashboardMessageService(),
      new MetaWhatsappClient(),
    );
    jest
      .spyOn(replies, 'submitNavigation')
      .mockImplementation(async (_event, part): Promise<SendResult> => {
        sent.push(part);
        return {
          state: 'SUBMITTED',
          messageId: 'wamid.outbound' + sent.length,
        };
      });
    engine = createEngine();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function adminTasks() {
    await engine.text(event(), route());
    await click(option('COMPANY'));
    await click(option('SUBCATEGORY'));
    await click(option('DEPARTMENT'));
  }
  async function teamTasks(viewIndex = 0, statusIndex = 0) {
    await engine.text(event(), route());
    await click(option('SECTION', viewIndex));
    await click(option('STATUS', statusIndex));
  }

  it('offers every accessible Admin company, including a single company, without auto-selection', async () => {
    await engine.text(event(), route());
    expect(session().context.level).toBe('COMPANIES');
    expect(
      session().offers.filter((o) => o.action.type === 'COMPANY'),
    ).toHaveLength(2);
    expect(session().context.companyId).toBeUndefined();
    memberships = memberships.slice(0, 1);
    await engine.text(event(), route());
    expect(session().context.level).toBe('COMPANIES');
    expect(session().offers).toHaveLength(1);
  });

  it('navigates the complete Admin hierarchy and retains creation date and query filters', async () => {
    await adminTasks();
    expect(session().context).toMatchObject({
      level: 'TASKS',
      date,
      companyId: c1,
      subcategoryId: sub,
      departmentId: dept,
      page: 1,
    });
    expect(list).toHaveBeenLastCalledWith(
      number,
      c1,
      expect.objectContaining({
        date,
        departmentId: dept,
        subcategoryId: sub,
        view: 'ALL',
      }),
      1,
      undefined,
    );
    await click(option('TASK'));
    expect(session().context.level).toBe('DETAIL');
    expect(detail).toHaveBeenCalledWith(
      number,
      c1,
      firstTask,
      expect.objectContaining({ date }),
    );
    expect(sent.filter((x) => typeof x === 'string').join('')).toContain(
      'Assigned By: Actual assigner',
    );
    expect(sent.filter((x) => typeof x === 'string').join('')).not.toContain(
      'different-creator',
    );
  });

  it.each([0, 1])(
    'supports Supervisor section %s with exact Phase 2 views and counts',
    async (section) => {
      actor.role = 'SUPERVISOR';
      await teamTasks(section, 1);
      expect(session().context).toMatchObject({
        level: 'TASKS',
        view: section === 0 ? 'MY_TASKS' : 'ASSIGNED_TASKS',
        status: 'PENDING',
        date,
      });
      expect(list).toHaveBeenCalledWith(
        number,
        undefined,
        expect.objectContaining({
          view: section === 0 ? 'MY_TASKS' : 'ASSIGNED_TASKS',
          status: 'PENDING',
        }),
        1,
        undefined,
      );
    },
  );

  it.each([0, 1, 2])(
    'supports Employee section %s without using creator identity',
    async (section) => {
      actor.role = 'EMPLOYEE';
      await teamTasks(section, 2);
      expect(session().context.view).toBe(
        ['FROM_ADMIN', 'FROM_SUPERVISOR', 'ALL_MY_TASKS'][section],
      );
      expect(session().context.status).toBe('COMPLETED');
      await click(option('TASK'));
      expect(detail).toHaveBeenCalledWith(
        number,
        c1,
        firstTask,
        expect.objectContaining({
          view: ['FROM_ADMIN', 'FROM_SUPERVISOR', 'ALL_MY_TASKS'][section],
        }),
      );
    },
  );

  it('offers exactly three aggregated statuses with no company selection', async () => {
    actor.role = 'EMPLOYEE';
    await engine.text(event(), route());
    await click(option('SECTION', 2));
    expect(session().context.level).toBe('STATUS');
    expect(session().context.companyId).toBeUndefined();
    expect(
      session().offers.filter((o) => o.action.type === 'STATUS'),
    ).toHaveLength(3);
    await click(option('STATUS', 0));
    expect(session().context.companyId).toBeUndefined();
    expect(session().context.level).toBe('TASKS');
  });

  it('paginates by five with stable membership, no skipped/duplicate tasks, and bounded first/last pages', async () => {
    await adminTasks();
    const ids: string[] = [];
    const collect = () =>
      ids.push(
        ...session()
          .offers.filter((o) => o.action.type === 'TASK')
          .map(
            (o) =>
              (o.action as Extract<DashboardAction, { type: 'TASK' }>).taskId,
          ),
      );
    collect();
    await click(option('NEXT'));
    collect();
    await click(option('NEXT'));
    collect();
    expect(ids).toEqual(tasks.map((t) => t.id));
    expect(new Set(ids).size).toBe(12);
    expect(option('NEXT')).toBeUndefined();
    const version = session().version;
    await engine.text(event('NEXT'), {
      kind: 'navigation',
      action: 'NEXT',
      sender: { number, userId: user, role: actor.role, memberships },
    });
    expect(session().version).toBe(version);
    expect(sent.at(-1)).toBe('No more results in that direction.');
    await click(option('PREVIOUS'));
    expect(session().context.page).toBe(2);
    await click(option('PREVIOUS'));
    expect(session().context.page).toBe(1);
    expect(option('PREVIOUS')).toBeUndefined();
  });

  it('BACK restores exactly one level, including the task page from which details opened', async () => {
    await adminTasks();
    await click(option('NEXT'));
    await click(option('TASK'));
    for (const level of [
      'TASKS',
      'DEPARTMENTS',
      'SUBCATEGORIES',
      'COMPANIES',
    ]) {
      await click(option('BACK'));
      expect(session().context.level).toBe(level);
      if (level === 'TASKS') expect(session().context.page).toBe(2);
    }
    const version = session().version;
    await engine.text(event('BACK'), {
      kind: 'navigation',
      action: 'BACK',
      sender: { number, userId: user, role: actor.role, memberships },
    });
    expect(session().version).toBe(version);
    expect(sent.at(-1)).toBe('You are at the dashboard root.');
  });

  it('handles no companies, empty hierarchy and empty task pages with a usable BACK action', async () => {
    memberships = [];
    await engine.text(event(), route());
    expect(sent.filter((x) => typeof x === 'string').join('')).toContain(
      'No companies available.',
    );
    memberships = [{ companyId: c1, companyName: 'Company', employeeId: null }];
    jest.spyOn(queries, 'subcategories').mockResolvedValue([]);
    await engine.text(event(), route());
    await click(option('COMPANY'));
    expect(session().context.level).toBe('SUBCATEGORIES');
    expect(option('BACK')).toBeDefined();
    jest
      .spyOn(queries, 'subcategories')
      .mockResolvedValue([{ id: sub, name: 'Store', ...counts }]);
    await click(option('BACK'));
    await click(option('COMPANY'));
    await click(option('SUBCATEGORY'));
    tasks = [];
    await click(option('DEPARTMENT'));
    expect(session().context.level).toBe('TASKS');
    expect(option('TASK')).toBeUndefined();
    expect(option('NEXT')).toBeUndefined();
  });

  it('survives recreation of service instances using the same persisted session and ledger protocol', async () => {
    await adminTasks();
    const next = option('NEXT');
    engine = createEngine();
    await click(next);
    expect(session().context.page).toBe(2);
  });

  it('sets an initial 30-minute expiry, refreshes on a list selection, and rejects at the expiry boundary', async () => {
    await engine.text(event(), route());
    const expires = session().expiresAt;
    expect(expires.valueOf() - Date.now()).toBe(1_800_000);
    const old = option('COMPANY');
    jest.advanceTimersByTime(60_000);
    await click(old);
    expect(session().expiresAt.valueOf()).toBe(expires.valueOf() + 60_000);
    jest.setSystemTime(session().expiresAt);
    const expired = structuredClone(session());
    await click(option('SUBCATEGORY'));
    expect(session()).toEqual(expired);
    expect(sent.at(-1)).toContain('invalid or expired');
    await engine.text(event(), route());
    expect(session().context.level).toBe('COMPANIES');
    expect(session().context.trail).toEqual([]);
    expect(session().expiresAt.valueOf()).toBeGreaterThan(expires.valueOf());
    await click(old);
    expect(session().context.level).toBe('COMPANIES');
    expect(sent.at(-1)).toBe(replaced);
  });

  it.each(['text', 'button'] as const)(
    'refreshes inactivity after each successful %s NEXT, PREVIOUS, and BACK',
    async (input) => {
      await adminTasks();
      for (const action of ['NEXT', 'PREVIOUS', 'BACK'] as const) {
        jest.advanceTimersByTime(60_000);
        if (input === 'text')
          await engine.text(event(action), navigationRoute(action));
        else await click(option(action));
        expect(session().expiresAt.valueOf() - Date.now()).toBe(1_800_000);
        if (action === 'BACK')
          expect(session().context.level).toBe('DEPARTMENTS');
        else expect(session().context.page).toBe(action === 'NEXT' ? 2 : 1);
      }
    },
  );

  it('ignores ordinary messages, invalid commands, and unavailable navigation with an active session', async () => {
    await engine.text(event(), route());
    const before = structuredClone(session());
    jest.advanceTimersByTime(60_000);
    await expect(
      engine.text(event('hello'), { kind: 'unhandled' }),
    ).resolves.toBe(false);
    await expect(
      engine.text(event('NEXT text'), {
        kind: 'invalid',
        reason: 'INVALID_COMMAND',
      }),
    ).resolves.toBe(false);
    for (const action of ['NEXT', 'PREVIOUS', 'BACK'] as const)
      await engine.text(event(action), navigationRoute(action));
    expect(session()).toEqual(before);
  });

  it.each([
    ['ALL TASKS', '2026-12-01', 'ALL'],
    ['ALL TASKS 03 DEC 2026', '2026-12-03', 'ALL'],
    ['PENDING TASKS', '2026-12-01', 'PENDING'],
    ['COMPLETED TASKS', '2026-12-01', 'COMPLETED'],
  ] as const)(
    '%s replaces every earlier list and navigation button without refreshing on a stale reply',
    async (body, expectedDate, status) => {
      await adminTasks();
      const old = [option('TASK'), option('NEXT'), option('BACK')];
      await click(option('NEXT'));
      old.push(option('PREVIOUS'));
      const before = structuredClone(session());
      jest.advanceTimersByTime(60_000);
      const inbound = event(body);
      const router = new WhatsAppCommandRouterService(access, queries);
      const routed = await router.route(inbound);
      await engine.text(inbound, routed);
      expect(session().version).toBeGreaterThan(before.version);
      expect(session().context).toMatchObject({
        level: 'COMPANIES',
        page: 1,
        trail: [],
        date: expectedDate,
        status,
      });
      expect(session().expiresAt.valueOf() - Date.now()).toBe(1_800_000);
      const current = structuredClone(session());
      jest.advanceTimersByTime(60_000);
      for (const offer of old) {
        await click(offer);
        expect(sent.at(-1)).toBe(replaced);
        expect(session()).toEqual(current);
      }
    },
  );

  it.each(['token', 'context', 'type'])(
    'rejects forged/stale interactive %s without changing session state',
    async (field) => {
      await engine.text(event(), route());
      const before = structuredClone(session());
      const offered = option('COMPANY');
      jest.advanceTimersByTime(60_000);
      await click(
        offered,
        field === 'token'
          ? { replyId: 'td_' + 'A'.repeat(32) }
          : field === 'context'
            ? { contextId: 'wamid.other' }
            : { replyType: 'button_reply' },
      );
      expect(session()).toEqual(before);
    },
  );

  it('rejects another sender or authenticated identity using someone else’s option', async () => {
    await engine.text(event(), route());
    const before = structuredClone(session());
    await click(option('COMPANY'), { number: '+919000000002' });
    expect(session()).toEqual(before);
    actor = { ...actor, id: employee };
    await click(option('COMPANY'));
    expect(session()).toEqual(before);
  });

  it('rejects role/auth-version changes and revoked company/task visibility before committing a selection', async () => {
    await engine.text(event(), route());
    const before = structuredClone(session());
    jest.advanceTimersByTime(60_000);
    actor.role = 'EMPLOYEE';
    await click(option('COMPANY'));
    expect(session()).toEqual(before);
    actor.role = 'ADMIN';
    actor.auth_version++;
    await click(option('COMPANY'));
    expect(session()).toEqual(before);
    actor.auth_version--;
    memberships = memberships.slice(1);
    await click(option('COMPANY'));
    expect(session()).toEqual(before);
    memberships.unshift({
      companyId: c1,
      companyName: 'Company One',
      employeeId: null,
    });
    await click(option('COMPANY'));
    await click(option('SUBCATEGORY'));
    await click(option('DEPARTMENT'));
    const taskVersion = session().version;
    detail.mockRejectedValue(new NotFoundException());
    await click(option('TASK'));
    expect(session().version).toBe(taskVersion);
  });

  it('does not execute duplicate and concurrent duplicate NEXT/BACK events twice', async () => {
    await adminTasks();
    const next = option('NEXT');
    const common = event();
    const input: WhatsAppDashboardInteraction = {
      ...common,
      replyId: next.token,
      contextId: next.messageId,
      replyType: 'button_reply',
    };
    const otherInstance = createEngine();
    await Promise.all([
      engine.interactive(input),
      otherInstance.interactive(input),
    ]);
    expect(session().context.page).toBe(2);
    const sentAfter = sent.length;
    await engine.interactive(input);
    expect(sent.length).toBe(sentAfter);
    const back = option('BACK');
    const backEvent = {
      ...event(),
      replyId: back.token,
      contextId: back.messageId,
      replyType: 'button_reply' as const,
    };
    await Promise.all([
      engine.interactive(backEvent),
      otherInstance.interactive(backEvent),
    ]);
    expect(session().context.level).toBe('DEPARTMENTS');
  });

  it('CAS prevents distinct concurrent events from consuming the same offered selection twice', async () => {
    await adminTasks();
    const next = option('NEXT');
    await Promise.all([click(next), click(next)]);
    expect(session().context.page).toBe(2);
    await click(next);
    expect(session().context.page).toBe(2);
  });

  it.each([true, false])(
    'keeps the replacement as the only active dashboard when its commit wins first=%s',
    async (rootFirst) => {
      await adminTasks();
      const next = option('NEXT');
      const commit = backing.commit;
      let release: () => void;
      let arrived: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const paused = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      jest.spyOn(backing, 'commit').mockImplementation(async (...args) => {
        if (args[5] !== rootFirst) {
          arrived();
          await gate;
        }
        return commit(...args);
      });
      const other = createEngine();
      const old = () => click(next);
      const start = () => other.text(event('ALL TASKS'), route());
      const waiting = rootFirst ? old() : start();
      await paused;
      try {
        await (rootFirst ? start() : old());
      } finally {
        release();
        await waiting;
      }
      expect(session().context).toMatchObject({
        level: 'COMPANIES',
        page: 1,
        trail: [],
      });
      const current = structuredClone(session());
      if (rootFirst) expect(sent.at(-1)).toBe(replaced);
      jest.advanceTimersByTime(60_000);
      await click(next);
      expect(sent.at(-1)).toBe(replaced);
      expect(session()).toEqual(current);
    },
  );

  it('can still consume an active legacy offer and identify it after the next root replaces it', async () => {
    await engine.text(event(), route());
    delete session().tokenScope;
    const old = option('COMPANY');
    old.token = 'td_' + 'L'.repeat(32);
    await click(old);
    expect(session().context.level).toBe('SUBCATEGORIES');
    await engine.text(event(), route());
    const current = structuredClone(session());
    await click(old);
    expect(sent.at(-1)).toBe(replaced);
    expect(session()).toEqual(current);
  });

  it('deduplicates root resets and outbound attempts durably, including a stopped SENDING event', async () => {
    const start = event();
    await engine.text(start, route());
    const version = session().version;
    const sentAfter = sent.length;
    engine = createEngine();
    await engine.text(start, route());
    expect(session().version).toBe(version);
    expect(sent.length).toBe(sentAfter);
    const row = [...backing.events.values()][0];
    row.state = 'SENDING';
    await engine.text(start, route());
    expect(sent.length).toBe(sentAfter);
  });

  it('does not mark failed interactive payloads as offered and records partial outcome without resending', async () => {
    jest
      .spyOn(replies, 'submitNavigation')
      .mockResolvedValueOnce({ state: 'SUBMITTED', messageId: 'wamid.text' })
      .mockResolvedValueOnce({ state: 'FAILED', code: 'META_130429' });
    const start = event();
    await engine.text(start, route());
    expect(session().offers.every((o) => !o.messageId)).toBe(true);
    expect([...backing.events.values()][0]).toMatchObject({
      state: 'FAILED',
      parts: 1,
      code: 'META_130429',
    });
    await engine.text(start, route());
    expect(replies.submitNavigation).toHaveBeenCalledTimes(2);
  });

  it('falls back to Phase 4 when the migration is not deployed; never creates sessions for TASK/unknown/invalid commands', async () => {
    jest.spyOn(backing, 'available').mockResolvedValue(false);
    await expect(engine.text(event(), route())).resolves.toBe(false);
    for (const result of [
      { kind: 'unhandled' },
      { kind: 'invalid', reason: 'INVALID_DATE' },
      { kind: 'rejected', reason: 'AUTHORIZATION_FAILED' },
    ] as WhatsAppRoutingResult[])
      await expect(engine.text(event(), result)).resolves.toBe(false);
    expect(backing.sessions.size).toBe(0);
    expect(backing.events.size).toBe(0);
  });

  it('stores only opaque random IDs and context identifiers, not names, phone numbers or descriptions', async () => {
    await adminTasks();
    expect(
      session().offers.every((o) => dashboardOptionPattern.test(o.token)),
    ).toBe(true);
    const persisted = JSON.stringify([...backing.sessions]);
    for (const secret of [
      number,
      'Full instructions',
      'Company One',
      'fixture@example.test',
    ])
      expect(persisted).not.toContain(secret);
    const interactive = sent.filter((part) => typeof part !== 'string');
    const payload = JSON.stringify(interactive);
    for (const internal of [c1, c2, sub, dept, firstTask, user])
      expect(payload).not.toContain(internal);
  });

  it('rejects malformed persisted offers without changing the session', async () => {
    await engine.text(event(), route());
    const originalOption = option('COMPANY');
    session().offers[0] = null as unknown as DashboardOffer;
    const version = session().version;
    await click(originalOption);
    expect(session().version).toBe(version);
    expect(sent.at(-1)).toContain('invalid or expired');
  });

  it.each(['SUPERVISOR', 'EMPLOYEE'] as const)(
    'BACK preserves the %s section/status hierarchy one level at a time',
    async (role) => {
      actor.role = role;
      await teamTasks(0, 1);
      const view = session().context.view;
      await click(option('TASK'));
      for (const level of ['TASKS', 'STATUS', 'SECTIONS']) {
        await click(option('BACK'));
        expect(session().context.level).toBe(level);
        expect(session().context.date).toBe(date);
        if (level !== 'SECTIONS') expect(session().context.view).toBe(view);
      }
    },
  );

  it('paginates long hierarchy menus within Meta limits without auto-selecting a company', async () => {
    memberships = Array.from({ length: 12 }, (_, i) => ({
      companyId: `00000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`,
      companyName: 'Company ' + i,
      employeeId: null,
    }));
    await engine.text(event(), route());
    expect(
      session().offers.filter((o) => o.action.type === 'COMPANY'),
    ).toHaveLength(5);
    await click(option('NEXT'));
    expect(session().context.choicePage).toBe(2);
    expect(session().context.companyId).toBeUndefined();
    expect(
      session().offers.filter((o) => o.action.type === 'COMPANY'),
    ).toHaveLength(5);
    await click(option('NEXT'));
    expect(
      session().offers.filter((o) => o.action.type === 'COMPANY'),
    ).toHaveLength(2);
    expect(option('NEXT')).toBeUndefined();
    await click(option('PREVIOUS'));
    expect(session().context.choicePage).toBe(2);
  });

  it('never offers more than five tasks even if a query adapter violates the page contract', async () => {
    await engine.text(event(), route());
    await click(option('COMPANY'));
    await click(option('SUBCATEGORY'));
    const version = session().version;
    list.mockResolvedValue({
      items: tasks.slice(0, 6),
      total: 12,
      page: 1,
      perPage: 5,
    });
    await click(option('DEPARTMENT'));
    expect(session().version).toBe(version);
    expect(session().context.level).toBe('DEPARTMENTS');
  });

  it.each(['ADMIN', 'SUPERVISOR', 'EMPLOYEE'] as const)(
    'reuses each authorized %s root summary once per request without cross-request caching',
    async (role) => {
      actor.role = role;
      const commands = new WhatsAppCommandRouterService(access, queries);
      const summary = jest.spyOn(queries, 'companies');
      const parts = role === 'ADMIN' ? 1 : role === 'SUPERVISOR' ? 2 : 3;
      for (let n = 1; n <= 2; n++) {
        const inbound = event();
        const routed = await commands.route(inbound);
        const expected = new WhatsAppDashboardMessageService().routing(routed);
        const begin = sent.length;
        await engine.text(inbound, routed);
        expect(summary).toHaveBeenCalledTimes(parts * n);
        expect(
          sent.slice(begin).filter((part) => typeof part === 'string'),
        ).toEqual(expected);
      }
    },
  );

  it('recomputes the summary if current memberships no longer match the routed request', async () => {
    const commands = new WhatsAppCommandRouterService(access, queries);
    const inbound = event();
    const routed = await commands.route(inbound);
    memberships = memberships.slice(0, 1);
    await engine.text(inbound, routed);
    expect(queries.companies).toHaveBeenCalledTimes(2);
    expect(
      session().offers.filter((o) => o.action.type === 'COMPANY'),
    ).toHaveLength(1);
    expect(
      sent.filter((part) => typeof part === 'string').join(''),
    ).not.toContain('Company Two');
  });

  it.each(['user', 'role', 'sender', 'date', 'status'] as const)(
    'does not reuse a root summary under a different %s context',
    async (field) => {
      const commands = new WhatsAppCommandRouterService(access, queries);
      const routed = await commands.route(event());
      if (routed.kind !== 'dashboard')
        throw new Error('Expected dashboard fixture');
      const context: DashboardContext = {
        level: 'COMPANIES',
        date: routed.date,
        status: routed.status,
        view: 'ALL',
        page: 1,
        choicePage: 1,
        trail: [],
      };
      if (field === 'user') routed.sender.userId = employee;
      if (field === 'role') routed.sender.role = 'EMPLOYEE';
      if (field === 'sender') routed.sender.number = '+919000000002';
      if (field === 'date') context.date = '2026-12-03';
      if (field === 'status') context.status = 'COMPLETED';
      await new WhatsAppDashboardNavigationViewService(
        queries,
        new WhatsAppDashboardMessageService(),
      ).render(number, actor, memberships, context, routed);
      expect(queries.companies).toHaveBeenCalledTimes(2);
      expect(queries.companies).toHaveBeenLastCalledWith(
        number,
        expect.objectContaining({
          date: context.date,
          status: context.status,
          view: 'ALL',
        }),
      );
    },
  );

  it.each([
    ['categorized', sub, dept],
    ['no department', null, null],
    ['department without subcategory', null, dept],
  ] as const)(
    'navigates the approved %s Admin path and restores it on BACK',
    async (_label, parentId, departmentId) => {
      jest.spyOn(queries, 'subcategories').mockResolvedValue([
        {
          id: parentId,
          name: parentId === null ? 'Uncategorized' : 'Store B',
          ...counts,
        },
      ]);
      jest
        .spyOn(queries, 'departments')
        .mockImplementation(async (_number, company, parent) => {
          if (company !== c1 || parent !== parentId)
            throw new ForbiddenException();
          return [
            {
              id: departmentId,
              name: departmentId === null ? 'No department' : 'Sales',
              active: true,
              ...counts,
            },
          ];
        });
      tasks = [
        {
          ...tasks[0],
          subcategoryId: parentId,
          subcategoryName: parentId === null ? null : 'Store B',
          departmentId,
          departmentName: departmentId === null ? null : 'Sales',
        },
      ];
      await adminTasks();
      expect(session().context).toMatchObject({
        companyId: c1,
        subcategoryId: parentId,
        departmentId,
      });
      expect(list).toHaveBeenLastCalledWith(
        number,
        c1,
        expect.objectContaining({ subcategoryId: parentId, departmentId }),
        1,
        undefined,
      );
      await click(option('TASK'));
      expect(detail).toHaveBeenLastCalledWith(
        number,
        c1,
        tasks[0].id,
        expect.objectContaining({ subcategoryId: parentId, departmentId }),
      );
      if (parentId === null)
        expect(
          sent.filter((part) => typeof part === 'string').join(''),
        ).toContain('Subcategory: Not categorized');
      if (departmentId === null)
        expect(
          sent.filter((part) => typeof part === 'string').join(''),
        ).toContain('Department: Not assigned to a department');
      await click(option('BACK'));
      expect(session().context.level).toBe('TASKS');
      expect(session().context.departmentId).toBe(departmentId);
      await click(option('BACK'));
      expect(session().context.level).toBe('DEPARTMENTS');
      expect(session().context.subcategoryId).toBe(parentId);
    },
  );

  it('pages every hierarchy option and formats only the current bounded page', async () => {
    const rows = Array.from({ length: 13 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`,
      name: `Store ${i}`,
      ...counts,
    }));
    jest.spyOn(queries, 'subcategories').mockResolvedValue(rows);
    jest
      .spyOn(queries, 'departments')
      .mockImplementation(async (_number, company, parent) => {
        if (company !== c1 || !rows.some((row) => row.id === parent))
          throw new ForbiddenException();
        return [{ id: dept, name: 'Sales', active: true, ...counts }];
      });
    await engine.text(event(), route());
    await click(option('COMPANY'));
    const seen: string[] = [];
    for (let p = 1; p <= 3; p++) {
      seen.push(
        ...session()
          .offers.filter((o) => o.action.type === 'SUBCATEGORY')
          .map(
            (o) =>
              (o.action as Extract<DashboardAction, { type: 'SUBCATEGORY' }>)
                .subcategoryId,
          ),
      );
      const text = sent
        .filter((part) => typeof part === 'string')
        .at(-1) as string;
      expect(text).toContain(`Store ${(p - 1) * 5}`);
      if (p < 3) {
        expect(text).not.toContain(`Store ${p * 5}\n`);
        await click(option('NEXT'));
      }
    }
    expect(seen).toEqual(rows.map((r) => r.id));
    expect(option('NEXT')).toBeUndefined();
    await click(option('PREVIOUS'));
    expect(session().context.choicePage).toBe(2);
    await click(option('SUBCATEGORY'));
    await click(option('BACK'));
    expect(session().context.choicePage).toBe(2);
  });

  const navigationRoute = (
    action: 'NEXT' | 'PREVIOUS' | 'BACK',
  ): WhatsAppRoutingResult => ({
    kind: 'navigation',
    action,
    sender: { number, userId: user, role: actor.role, memberships },
  });
  const identity = (): DashboardIdentity => ({
    key: [...backing.sessions.keys()][0],
    userId: actor.id,
    role: actor.role,
    authVersion: actor.auth_version,
  });

  it('recovers stale PROCESSING exactly once across competing instances and fences the paused worker', async () => {
    await adminTasks();
    const inbound = event('NEXT');
    const who = identity();
    const abandoned = await backing.claim(who, inbound.messageId);
    const before = structuredClone(session());
    jest.advanceTimersByTime(dashboardEventStaleMs);
    await Promise.all([
      engine.text(inbound, navigationRoute('NEXT')),
      createEngine().text(inbound, navigationRoute('NEXT')),
    ]);
    expect(session().context.page).toBe(2);
    const after = structuredClone(session());
    const sends = sent.length;
    expect(
      await backing.commit(
        who,
        inbound.messageId,
        after.version,
        before.context,
        before.offers,
        false,
        abandoned,
      ),
    ).toBeUndefined();
    expect(await backing.sending(who, inbound.messageId, abandoned)).toBe(
      false,
    );
    await backing.outcome(who, inbound.messageId, 'UNCERTAIN', 0, abandoned);
    expect(backing.events.get(who.key + inbound.messageId).state).toBe(
      'SUBMITTED',
    );
    await engine.text(inbound, navigationRoute('NEXT'));
    expect(session()).toEqual(after);
    expect(sent).toHaveLength(sends);
  });

  it.each(['ALL TASKS', 'NEXT', 'BACK'] as const)(
    'recovers PREPARED %s without repeating the committed transition or extending expiry',
    async (body) => {
      await adminTasks();
      const inbound = event(body);
      const routed = body === 'ALL TASKS' ? route() : navigationRoute(body);
      jest.spyOn(backing, 'sending').mockResolvedValueOnce(false);
      await engine.text(inbound, routed);
      const prepared = structuredClone(session());
      const who = identity();
      expect(backing.events.get(who.key + inbound.messageId).state).toBe(
        'PREPARED',
      );
      jest.advanceTimersByTime(dashboardEventStaleMs);
      const sends = sent.length;
      await createEngine().text(inbound, routed);
      expect(session().context).toEqual(prepared.context);
      expect(session().expiresAt).toEqual(prepared.expiresAt);
      expect(session().version).toBe(prepared.version + 1);
      expect(sent.length).toBeGreaterThan(sends);
      const submitted = sent.length;
      await engine.text(inbound, routed);
      expect(sent).toHaveLength(submitted);
    },
  );

  it('fences a live paused worker while its replacement is still processing the same event', async () => {
    await adminTasks();
    const inbound = event('NEXT');
    const query = list.getMockImplementation();
    let releaseOld: () => void;
    let releaseNew: () => void;
    let enteredOld: () => void;
    let enteredNew: () => void;
    const oldReady = new Promise<void>((resolve) => {
      enteredOld = resolve;
    });
    const newReady = new Promise<void>((resolve) => {
      enteredNew = resolve;
    });
    const oldGate = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    const newGate = new Promise<void>((resolve) => {
      releaseNew = resolve;
    });
    list
      .mockImplementationOnce(async (...args) => {
        enteredOld();
        await oldGate;
        return query(...args);
      })
      .mockImplementationOnce(async (...args) => {
        enteredNew();
        await newGate;
        return query(...args);
      });
    const oldWorker = engine.text(inbound, navigationRoute('NEXT'));
    await oldReady;
    jest.advanceTimersByTime(dashboardEventStaleMs);
    const newWorker = createEngine().text(inbound, navigationRoute('NEXT'));
    await newReady;
    const before = structuredClone(session());
    const sends = sent.length;
    releaseOld();
    await oldWorker;
    expect(session()).toEqual(before);
    expect(sent).toHaveLength(sends);
    expect(backing.events.get(identity().key + inbound.messageId).state).toBe(
      'PROCESSING',
    );
    releaseNew();
    await newWorker;
    expect(session().context.page).toBe(2);
    expect(backing.events.get(identity().key + inbound.messageId).state).toBe(
      'SUBMITTED',
    );
  });

  it.each(['expired', 'superseded'] as const)(
    'returns the existing safe restart response for %s PREPARED context without a query or transition',
    async (kind) => {
      await adminTasks();
      const inbound = event('NEXT');
      jest.spyOn(backing, 'sending').mockResolvedValueOnce(false);
      await engine.text(inbound, navigationRoute('NEXT'));
      if (kind === 'expired') jest.setSystemTime(session().expiresAt);
      else {
        await engine.text(event(), route());
        jest.advanceTimersByTime(dashboardEventStaleMs);
      }
      const before = structuredClone(session());
      list.mockClear();
      const summaries = jest.spyOn(queries, 'companies').mockClear();
      await createEngine().text(inbound, navigationRoute('NEXT'));
      expect(session()).toEqual(before);
      expect(list).not.toHaveBeenCalled();
      expect(summaries).not.toHaveBeenCalled();
      expect(sent.at(-1)).toContain('invalid or expired');
    },
  );

  it('does not resend SENDING after Meta acceptance and a crash before progress/outcome persistence', async () => {
    const inbound = event();
    jest
      .spyOn(backing, 'progress')
      .mockRejectedValueOnce(new Error('simulated crash'));
    jest.spyOn(backing, 'outcome').mockResolvedValueOnce(undefined);
    await expect(engine.text(inbound, route())).rejects.toThrow(
      'simulated crash',
    );
    const row = [...backing.events.values()][0];
    expect(row.state).toBe('SENDING');
    expect(row.parts ?? 0).toBe(0);
    expect(sent).toHaveLength(1);
    jest.advanceTimersByTime(dashboardEventStaleMs);
    await createEngine().text(inbound, route());
    expect(sent).toHaveLength(1);
    expect(row.state).toBe('SENDING');
    await engine.text(event(), route());
    expect(sent.length).toBeGreaterThan(1);
    expect(session().context.level).toBe('COMPANIES');
  });

  it.each(['SUBMITTED', 'FAILED', 'UNCERTAIN', 'REJECTED', 'SENDING'])(
    'does not reclaim stale %s events',
    async (state) => {
      await engine.text(event(), route());
      const who = identity();
      const inbound = event();
      await backing.claim(who, inbound.messageId);
      backing.events.get(who.key + inbound.messageId).state = state;
      jest.advanceTimersByTime(dashboardEventStaleMs);
      const before = structuredClone(session());
      const sends = sent.length;
      await engine.text(inbound, route());
      expect(session()).toEqual(before);
      expect(sent).toHaveLength(sends);
    },
  );

  it.each([
    'missing date',
    'invalid date',
    'missing company',
    'missing department',
    'invalid trail',
  ])(
    'rejects %s before any dashboard query and permits ALL TASKS restart',
    async (kind) => {
      await adminTasks();
      const offered = option('TASK');
      if (kind === 'missing date') delete session().context.date;
      if (kind === 'invalid date') session().context.date = '2026-02-30';
      if (kind === 'missing company') delete session().context.companyId;
      if (kind === 'missing department') delete session().context.departmentId;
      if (kind === 'invalid trail') session().context.trail.pop();
      const before = structuredClone(session());
      list.mockClear();
      detail.mockClear();
      const summaries = jest.spyOn(queries, 'companies').mockClear();
      await click(offered);
      expect(session()).toEqual(before);
      expect(list).not.toHaveBeenCalled();
      expect(detail).not.toHaveBeenCalled();
      expect(summaries).not.toHaveBeenCalled();
      expect(sent.at(-1)).toContain('invalid or expired');
      await engine.text(event(), route());
      expect(session().context.level).toBe('COMPANIES');
      expect(session().context.date).toBe(date);
    },
  );
});
