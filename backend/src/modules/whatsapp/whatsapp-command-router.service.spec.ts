import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { CoreService, type Actor } from '../core/core.service';
import { TaskService } from '../task/task.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { WhatsAppDashboardService } from './whatsapp-dashboard.service';
import {
  WhatsAppCommandRouterService,
  type WhatsAppInboundText,
} from './whatsapp-command-router.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('WhatsApp dashboard command routing', () => {
  const event: WhatsAppInboundText = {
    channel: '123456',
    messageId: 'wamid.command',
    number: '+919000000001',
    timestamp: Date.parse('2026-11-30T20:00:00Z'),
    body: 'ALL TASKS',
  };
  const memberships = [
    {
      companyId: '00000000-0000-4000-8000-000000000001',
      companyName: 'First',
      employeeId: null,
    },
    {
      companyId: '00000000-0000-4000-8000-000000000002',
      companyName: 'Second',
      employeeId: null,
    },
  ];
  let actor: Actor;
  let access: WhatsAppDashboardAccessService;
  let dashboard: WhatsAppDashboardService;
  let router: WhatsAppCommandRouterService;
  let resolve: jest.SpyInstance;
  let companies: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-30T20:00:00Z'));
    actor = {
      id: '00000000-0000-4000-8000-000000000003',
      role: 'ADMIN',
      display_name: 'A display name is not an identity',
      email: 'fixture@example.test',
      auth_version: 1,
    };
    access = new WhatsAppDashboardAccessService(new CoreService());
    dashboard = new WhatsAppDashboardService(
      access,
      new TaskService(new CoreService()),
    );
    resolve = jest
      .spyOn(access, 'resolve')
      .mockImplementation(async () => ({ actor, memberships }));
    const summaries = memberships.map((m) => ({
      companyId: m.companyId,
      companyName: m.companyName,
      total: 0,
      pending: 0,
      inProgress: 0,
      completed: 0,
    }));
    companies = jest.spyOn(dashboard, 'companies').mockResolvedValue(summaries);
    router = new WhatsAppCommandRouterService(access, dashboard);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([
    ['ADMIN', ['ALL']],
    ['SUPERVISOR', ['MY_TASKS', 'ASSIGNED_TASKS']],
    ['EMPLOYEE', ['FROM_ADMIN', 'FROM_SUPERVISOR', 'ALL_MY_TASKS']],
  ] as const)(
    'routes %s reads to every permitted role view without picking a company',
    async (role, views) => {
      actor.role = role;
      const result = await router.route(event);
      expect(result.kind).toBe('dashboard');
      if (result.kind !== 'dashboard') throw new Error('Expected dashboard');
      expect(result.sender.userId).toBe(actor.id);
      expect(result.sender.number).toBe(event.number);
      expect(result.sender.memberships).toEqual(memberships);
      expect(result.date).toBe('2026-12-01');
      expect(result.views.map((v) => v.view)).toEqual([...views]);
      for (const view of views)
        expect(companies).toHaveBeenCalledWith(event.number, {
          date: '2026-12-01',
          status: 'ALL',
          view,
        });
      expect(result.views.every((v) => v.companies.length === 2)).toBe(true);
      expect(resolve).toHaveBeenCalledWith(event.number);
    },
  );

  it.each([
    ['ALL TASKS 02 DEC 2026', '2026-12-02', 'ALL'],
    ['PENDING TASKS', '2026-12-01', 'PENDING'],
    ['COMPLETED TASKS', '2026-12-01', 'COMPLETED'],
  ])(
    'routes %s to Phase 2 with the exact date/status semantics',
    async (body, date, status) => {
      await expect(router.route({ ...event, body })).resolves.toMatchObject({
        kind: 'dashboard',
        date,
        status,
      });
      expect(companies).toHaveBeenCalledWith(event.number, {
        date,
        status,
        view: 'ALL',
      });
    },
  );

  it.each(['NEXT', 'PREVIOUS', 'BACK'])(
    'returns %s as an authorized event without querying pages or keeping navigation state',
    async (body) => {
      await expect(router.route({ ...event, body })).resolves.toMatchObject({
        kind: 'navigation',
        action: body,
        sender: { userId: actor.id },
      });
      await expect(router.route({ ...event, body })).resolves.toMatchObject({
        kind: 'navigation',
        action: body,
      });
      expect(resolve).toHaveBeenCalledTimes(2);
      expect(companies).not.toHaveBeenCalled();
    },
  );

  it.each([
    'inactive user',
    'inactive membership',
    'unknown sender',
    'ambiguous sender',
  ])('rejects %s through Phase 2 authorization', async (reason) => {
    resolve.mockRejectedValue(new ForbiddenException(reason));
    await expect(router.route(event)).resolves.toEqual({
      kind: 'rejected',
      reason: 'AUTHORIZATION_FAILED',
    });
    expect(companies).not.toHaveBeenCalled();
  });

  it('rejects company access revoked during Phase 2 query authorization', async () => {
    companies.mockRejectedValue(
      new ForbiddenException('Company access unavailable.'),
    );
    await expect(router.route(event)).resolves.toEqual({
      kind: 'rejected',
      reason: 'AUTHORIZATION_FAILED',
    });
  });

  it.each([new BadRequestException(), new UnauthorizedException()])(
    'fails closed for authorization exception %p',
    async (error) => {
      resolve.mockRejectedValue(error);
      await expect(router.route({ ...event, body: 'NEXT' })).resolves.toEqual({
        kind: 'rejected',
        reason: 'AUTHORIZATION_FAILED',
      });
    },
  );

  it('does not accept an empty company set', async () => {
    resolve.mockResolvedValue({ actor, memberships: [] });
    await expect(router.route(event)).resolves.toEqual({
      kind: 'rejected',
      reason: 'AUTHORIZATION_FAILED',
    });
    expect(companies).not.toHaveBeenCalled();
  });

  it('propagates operational failures to existing webhook retry/error handling', async () => {
    const error = new Error('Synthetic database failure');
    companies.mockRejectedValue(error);
    await expect(router.route(event)).rejects.toBe(error);
  });

  it.each([
    'TASK\nCompany: First\nDescription: ALL TASKS',
    'TASK',
    'Hi',
    'please show all tasks',
  ])(
    'leaves %j to the existing handler without authorization or dashboard queries',
    async (body) => {
      await expect(router.route({ ...event, body })).resolves.toEqual({
        kind: 'unhandled',
      });
      expect(resolve).not.toHaveBeenCalled();
      expect(companies).not.toHaveBeenCalled();
    },
  );

  it.each([
    'ALL TASKS tomorrow',
    'ALL TASKS 31 NOV 2026',
    'PENDING TASKS First',
    'NEXT 2',
  ])(
    'rejects malformed dashboard command %j before any authorization or reads',
    async (body) => {
      await expect(router.route({ ...event, body })).resolves.toMatchObject({
        kind: 'invalid',
      });
      expect(resolve).not.toHaveBeenCalled();
      expect(companies).not.toHaveBeenCalled();
    },
  );

  it('revalidates duplicate dashboard reads and creates no idempotency/session state', async () => {
    await router.route(event);
    await router.route(event);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(companies).toHaveBeenCalledTimes(2);
  });
});
