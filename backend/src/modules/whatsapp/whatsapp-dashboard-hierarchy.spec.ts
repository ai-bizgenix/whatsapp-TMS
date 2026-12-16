import { ForbiddenException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CoreService, type Actor } from '../core/core.service';
import { TaskService } from '../task/task.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { WhatsAppDashboardService } from './whatsapp-dashboard.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

// SQL contracts and fixture rows only. No PostgreSQL/migrations are executed.
describe('bounded authorized Admin hierarchy and null hierarchy filters', () => {
  const company = '00000000-0000-4000-8000-000000000001';
  const sub = '00000000-0000-4000-8000-000000000002';
  const dept = '00000000-0000-4000-8000-000000000003';
  const foreign = '00000000-0000-4000-8000-000000000004';
  const phone = '+919000000001';
  const filter = {
    date: '2026-12-01',
    view: 'ALL' as const,
    status: 'PENDING' as const,
  };
  const counts = { total: 1, pending: 1, inProgress: 0, completed: 0 };
  let actor: Actor;
  let manager: EntityManager;
  let query: jest.Mock;
  let service: WhatsAppDashboardService;
  let rows: ({ id: string | null; name: string } & typeof counts)[];
  let matches: boolean;
  beforeEach(() => {
    actor = {
      id: sub,
      role: 'ADMIN',
      auth_version: 1,
      display_name: 'Fixture',
      email: 'fixture@example.test',
    };
    matches = true;
    rows = [{ id: null, name: 'Uncategorized', ...counts }];
    query = jest.fn(async (sql: string, parameters: unknown[] = []) => {
      if (sql.startsWith('SELECT name FROM'))
        return matches ? [{ name: 'Store B' }] : [];
      if (sql.startsWith('SELECT id FROM public.'))
        return matches ? [{ id: dept }] : [];
      if (sql.includes('page_state AS')) {
        const size = parameters.at(-2) as number;
        const requested = parameters.at(-1) as number;
        const page = Math.min(
          requested,
          Math.max(1, Math.ceil(rows.length / size)),
        );
        const selected = rows.slice((page - 1) * size, page * size);
        return (selected.length ? selected : [{ id: null }]).map((row) => ({
          ...row,
          __total: rows.length,
          __page: page,
        }));
      }
      if (sql.startsWith('SELECT count')) return [counts];
      if (sql.startsWith('SELECT * FROM'))
        return [
          {
            id: dept,
            companyId: company,
            departmentId: null,
            subcategoryId: null,
          },
        ];
      return [];
    });
    manager = { query } as unknown as EntityManager;
    const core = new CoreService();
    const access = new WhatsAppDashboardAccessService(core);
    jest
      .spyOn(access, 'scoped')
      .mockImplementation(async (_number, c, read) => {
        if (c !== company) throw new ForbiddenException();
        return read(
          manager,
          { companyId: company, companyName: 'Company', employeeId: null },
          actor,
        );
      });
    const tasks = new TaskService(core);
    jest
      .spyOn(tasks, 'dashboardReadQuery')
      .mockImplementation(async (_m, scope) => ({
        sql: 'SELECT * FROM fixture_tasks WHERE company_id=$1',
        parameters: [scope.companyId],
        dueDate: null,
        reschedulesAvailable: false,
      }));
    service = new WhatsAppDashboardService(access, tasks);
  });
  afterEach(() => jest.restoreAllMocks());
  const statement = () =>
    query.mock.calls.find(([sql]) => sql.includes('page_state AS')) as [
      string,
      unknown[],
    ];

  it('keeps real subcategories and adds a null navigation group only for matching uncategorized tasks', async () => {
    const result = await service.hierarchyPage(
      phone,
      company,
      'SUBCATEGORIES',
      filter,
    );
    expect(result.items).toEqual(rows);
    const [sql, params] = statement();
    expect(sql).toContain('FROM public.subcategories unit');
    expect(sql).toContain('WHERE unit.company_id=$');
    expect(sql).toContain("NULL::uuid AS id, 'Uncategorized'");
    expect(sql).toContain('WHERE t."subcategoryId" IS NULL');
    expect(sql).toContain('HAVING count(t.id) > 0');
    expect(sql).toContain("visible.status = 'IN_PROGRESS'");
    expect(params).toContain(company);
  });
  it.each([null, sub])(
    'bounds departments within selected parent %s and validates its company',
    async (parent) => {
      rows = [
        {
          id: parent === null ? null : dept,
          name: parent === null ? 'No department' : 'Sales',
          ...counts,
        },
      ];
      const result = await service.hierarchyPage(
        phone,
        company,
        'DEPARTMENTS',
        { ...filter, subcategoryId: parent },
      );
      expect(result.parentName).toBe(
        parent === null ? 'Uncategorized' : 'Store B',
      );
      const [sql, params] = statement();
      expect(sql).toContain('FROM public.departments unit');
      expect(sql).toContain('unit.subcategory_id IS NOT DISTINCT FROM $');
      expect(params.at(-3)).toBe(parent);
      if (parent === null) expect(sql).toContain('d.subcategory_id IS NULL');
      else expect(sql).toContain('AND false');
      expect(result.items[0].id).toBe(parent === null ? null : dept);
    },
  );
  it('keeps every authorized option reachable in deterministic bounded pages', async () => {
    rows = Array.from({ length: 14 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`,
      name: `Store ${i}`,
      ...counts,
    }));
    const seen: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const result = await service.hierarchyPage(
        phone,
        company,
        'SUBCATEGORIES',
        filter,
        page,
      );
      expect(result.items.length).toBeLessThanOrEqual(5);
      seen.push(...result.items.map((row) => row.id));
      const [sql, params] = query.mock.calls
        .filter(([sql]) => sql.includes('page_state AS'))
        .at(-1);
      expect(sql).toContain('LIMIT $');
      expect(sql).toContain('OFFSET');
      expect(sql).toContain('ORDER BY __group, lower(name), id');
      expect(params.slice(-2)).toEqual([5, page]);
    }
    expect(seen).toEqual(rows.map((row) => row.id));
  });
  it('keeps actual departments without a subcategory under Uncategorized without inventing a relationship', async () => {
    rows = [{ id: dept, name: 'Sales', ...counts }];
    const result = await service.hierarchyPage(phone, company, 'DEPARTMENTS', {
      ...filter,
      subcategoryId: null,
    });
    expect(result.parentName).toBe('Uncategorized');
    expect(result.items).toEqual(rows);
    const [sql, params] = statement();
    expect(sql).toContain('unit.subcategory_id IS NOT DISTINCT FROM $');
    expect(sql).toContain('d.subcategory_id IS NULL');
    expect(params.at(-3)).toBeNull();
    expect(
      query.mock.calls.every(
        ([statement]) => !/\b(INSERT|UPDATE|DELETE)\b/.test(statement),
      ),
    ).toBe(true);
  });
  it.each([
    ['SUBCATEGORIES', {}],
    ['DEPARTMENTS', { subcategoryId: null }],
  ] as const)(
    'rejects foreign company %s hierarchy before any task read',
    async (level, extra) => {
      await expect(
        service.hierarchyPage(phone, foreign, level, { ...filter, ...extra }),
      ).rejects.toThrow();
      expect(query).not.toHaveBeenCalled();
    },
  );
  it('rejects missing or foreign parent and mismatched null-parent department selections', async () => {
    matches = false;
    await expect(
      service.hierarchyPage(phone, company, 'DEPARTMENTS', {
        ...filter,
        subcategoryId: sub,
      }),
    ).rejects.toThrow();
    await expect(
      service.hierarchyPage(phone, company, 'DEPARTMENTS', filter),
    ).rejects.toThrow();
    await expect(
      service.detail(phone, company, dept, {
        ...filter,
        subcategoryId: null,
        departmentId: dept,
      }),
    ).rejects.toThrow();
    const select = query.mock.calls.find(([sql]) =>
      sql.startsWith('SELECT id FROM public.departments'),
    );
    expect(select[0]).toContain('subcategory_id IS NULL');
    expect(
      query.mock.calls.some(([sql]) => sql.includes('page_state AS')),
    ).toBe(false);
  });
  it.each(['SUPERVISOR', 'EMPLOYEE'] as const)(
    'does not broaden %s visibility for null groups',
    async (role) => {
      actor.role = role;
      await expect(
        service.hierarchyPage(phone, company, 'SUBCATEGORIES', filter),
      ).rejects.toThrow();
      await expect(
        service.summary(phone, company, {
          ...filter,
          view: role === 'SUPERVISOR' ? 'MY_TASKS' : 'ALL_MY_TASKS',
          subcategoryId: null,
        }),
      ).rejects.toThrow();
      expect(query).not.toHaveBeenCalled();
    },
  );
  it('uses matching null filters for totals and details, while company totals remain unfiltered', async () => {
    await expect(service.summary(phone, company, filter)).resolves.toEqual(
      counts,
    );
    const total = query.mock.calls.at(-1)[0];
    expect(total).not.toContain('d.subcategory_id IS NULL');
    const selected = { ...filter, subcategoryId: null, departmentId: null };
    await expect(service.summary(phone, company, selected)).resolves.toEqual(
      counts,
    );
    expect(query.mock.calls.at(-1)[0]).toContain(
      'visible."departmentId" IS NULL',
    );
    await expect(
      service.detail(phone, company, dept, selected),
    ).resolves.toMatchObject({ departmentId: null, subcategoryId: null });
    expect(query.mock.calls.at(-1)[0]).toContain('d.subcategory_id IS NULL');
    expect(query.mock.calls.at(-1)[0]).toContain(
      'visible."departmentId" IS NULL',
    );
    expect(
      query.mock.calls.every(
        ([sql]) => !/\b(INSERT|UPDATE|DELETE|ALTER|CREATE)\b/.test(sql),
      ),
    ).toBe(true);
  });
});
