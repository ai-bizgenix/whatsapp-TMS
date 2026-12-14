import {
  WhatsAppDashboardService,
  type DashboardTask,
} from './whatsapp-dashboard.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { CoreService, type Actor } from '../core/core.service';
import { TaskService } from '../task/task.service';
import type { EntityManager } from 'typeorm';
import { validatePagination } from './dashboard-cursor';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('dashboard combined-company cursor traversal', () => {
  const uuid = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const phone = '+919000000001';
  const filters = {
    date: '2026-12-01',
    status: 'PENDING' as const,
    view: 'ALL_MY_TASKS' as const,
  };
  let actor: Actor;
  let companies: string[];
  let data: (DashboardTask & { __cursorTime: string })[];
  let service: WhatsAppDashboardService;
  let access: WhatsAppDashboardAccessService;
  let calls: string[];
  beforeEach(() => {
    actor = {
      id: uuid(100),
      role: 'EMPLOYEE',
      auth_version: 1,
      display_name: 'Fixture',
      email: 'fixture@example.test',
    };
    companies = [uuid(1), uuid(2)];
    calls = [];
    data = Array.from({ length: 14 }, (_, i) => ({
      id: uuid(i + 10),
      companyId: companies[i % 2],
      __cursorTime: `2026-12-01T12:00:00.${String(999999 - i).padStart(6, '0')}Z`,
    })) as typeof data;
    access = new WhatsAppDashboardAccessService(new CoreService());
    jest.spyOn(access, 'resolve').mockImplementation(async () => ({
      actor,
      memberships: companies.map((companyId) => ({
        companyId,
        companyName: companyId,
        employeeId: uuid(101),
      })),
    }));
    const readCompany = async (companyId, read) => {
      if (!companies.includes(companyId)) throw new Error('unauthorized');
      calls.push(companyId);
      const rows = data.filter((t) => t.companyId === companyId);
      const manager = {
        query: jest.fn(async (sql: string, params: string[]) => {
          if (sql.startsWith('SELECT count')) return [{ total: rows.length }];
          expect(sql).toContain('LIMIT 6');
          expect(sql).not.toContain('OFFSET');
          expect(sql).toContain('SS.US');
          const [time, id] = params;
          return rows
            .filter(
              (t) =>
                !time ||
                t.__cursorTime < time ||
                (t.__cursorTime === time && t.id > id),
            )
            .sort((a, b) =>
              a.__cursorTime === b.__cursorTime
                ? a.id.localeCompare(b.id)
                : b.__cursorTime.localeCompare(a.__cursorTime),
            )
            .slice(0, 6);
        }),
      } as unknown as EntityManager;
      return read(
        manager,
        { companyId, companyName: companyId, employeeId: uuid(101) },
        actor,
      );
    };
    jest
      .spyOn(access, 'allCompanies')
      .mockImplementation(async (_n, read) =>
        Promise.all(companies.map((c) => readCompany(c, read))),
      );
    jest
      .spyOn(access, 'scoped')
      .mockImplementation(async (_n, c, read) => readCompany(c, read));
    service = new WhatsAppDashboardService(
      access,
      new TaskService(new CoreService()),
    );
    jest
      .spyOn(
        service as unknown as {
          query: (
            ...args: unknown[]
          ) => Promise<{ sql: string; parameters: unknown[] }>;
        },
        'query',
      )
      .mockResolvedValue({ sql: 'SELECT scoped_tasks', parameters: [] });
  });
  afterEach(() => jest.restoreAllMocks());
  const first = () => service.cursorPage(phone, undefined, filters);
  const next = (page: Awaited<ReturnType<typeof first>>) =>
    service.cursorPage(phone, undefined, filters, page.page + 1, {
      binding: page.pagination.binding,
      anchors: [...page.pagination.anchors, page.pagination.next],
    });
  it('merges six bounded candidates per authorized company into five globally ordered tasks', async () => {
    const page = await first();
    expect(page.items.map((t) => t.id)).toEqual(
      data.slice(0, 5).map((t) => t.id),
    );
    expect(new Set(page.items.map((t) => t.companyId)).size).toBe(2);
    expect(calls).toEqual(companies);
    expect(page.total).toBe(14);
  });
  it('binds explicit Admin null hierarchy selections separately from unfiltered cursors', async () => {
    actor.role = 'ADMIN';
    const selected = { ...filters, view: 'ALL' as const };
    const unfiltered = await service.cursorPage(phone, companies[0], selected);
    const uncategorized = await service.cursorPage(phone, companies[0], {
      ...selected,
      subcategoryId: null,
      departmentId: null,
    });
    expect(uncategorized.pagination.binding).not.toBe(
      unfiltered.pagination.binding,
    );
    calls.length = 0;
    await expect(
      service.cursorPage(
        phone,
        companies[0],
        { ...selected, subcategoryId: null, departmentId: null },
        1,
        unfiltered.pagination,
      ),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });
  it.each(['insert', 'remove'] as const)(
    'keeps forward pages stable after %s before the cursor',
    async (change) => {
      const expected = data.map((t) => t.id);
      const page = await first();
      if (change === 'insert')
        data.unshift({
          ...data[0],
          id: uuid(500),
          __cursorTime: '2026-12-01T13:00:00.000000Z',
        });
      else data.shift();
      const second = await next(page);
      const third = await next(second);
      const seen = [...page.items, ...second.items, ...third.items].map(
        (t) => t.id,
      );
      expect(seen).toEqual(expected);
      expect(new Set(seen).size).toBe(14);
      const previous = await service.cursorPage(phone, undefined, filters, 1, {
        binding: page.pagination.binding,
        anchors: [null],
      });
      expect(previous.page).toBe(1);
      expect(access.resolve).toHaveBeenCalledTimes(4);
    },
  );
  it('uses UUID as tie breaker for identical microsecond timestamps', async () => {
    data.forEach((t) => (t.__cursorTime = '2026-12-01T12:00:00.123456Z'));
    const page = await first();
    const second = await next(page);
    expect([...page.items, ...second.items].map((t) => t.id)).toEqual(
      data.slice(0, 10).map((t) => t.id),
    );
  });
  it.each([
    'user',
    'role',
    'scope',
    'section',
    'date',
    'status',
    'sender',
  ] as const)(
    'rejects cursor reuse after %s changes before reading tasks',
    async (change) => {
      const page = await first();
      calls.length = 0;
      const changed = { ...filters };
      let number = phone;
      if (change === 'user') actor.id = uuid(900);
      if (change === 'role') actor.role = 'SUPERVISOR';
      if (change === 'scope') companies.pop();
      if (change === 'section') Object.assign(changed, { view: 'FROM_ADMIN' });
      if (change === 'date') changed.date = '2026-12-02';
      if (change === 'status') Object.assign(changed, { status: 'COMPLETED' });
      if (change === 'sender') number = '+919000000002';
      await expect(
        service.cursorPage(number, undefined, changed, 2, {
          binding: page.pagination.binding,
          anchors: [null, page.pagination.next],
        }),
      ).rejects.toThrow();
      expect(calls).toEqual([]);
    },
  );
  it('rejects absent, malformed and non-monotonic anchors', async () => {
    await expect(
      service.cursorPage(phone, undefined, filters, 2),
    ).rejects.toThrow();
    const page = await first();
    expect(() =>
      validatePagination(
        {
          ...page.pagination,
          anchors: [null, { time: 'invalid', id: uuid(10) }],
        },
        2,
      ),
    ).toThrow();
    expect(() =>
      validatePagination(
        {
          ...page.pagination,
          anchors: [null, page.pagination.next, page.pagination.next],
        },
        3,
      ),
    ).toThrow();
  });
});
