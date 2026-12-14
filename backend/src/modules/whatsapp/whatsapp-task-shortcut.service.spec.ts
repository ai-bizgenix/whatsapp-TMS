import { ForbiddenException } from '@nestjs/common';
import type { Actor, WorkScope } from '../core/core.service';
import type { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import { WhatsAppTaskShortcutService } from './whatsapp-task-shortcut.service';
import type { WhatsAppTaskShortcutScopeService } from './whatsapp-task-shortcut.scope.service';
import type {
  ShortcutActor,
  ShortcutCode,
  ShortcutPlacement,
  ShortcutRosterRow,
} from './whatsapp-task-shortcut.types';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

const number = '+919000000001';
const timestamp = Date.parse('2026-12-05T08:00:00Z');

function placement(
  code: ShortcutCode,
  departmentId: string,
  departmentName: string,
): ShortcutPlacement {
  return {
    companyId: code === 'AN' ? 'real-estate' : 'sarees',
    companyCode: code === 'AN' ? 'AN' : 'PARAS SAREE ART',
    code,
    shopId: code === 'AN' ? null : code.toLowerCase(),
    shopCode: code === 'AN' ? null : code,
    departmentId,
    departmentName,
  };
}

const production = placement('PSA', 'psa-production', 'Production');
const sales = placement('PSA', 'psa-sales', 'Sales');
const pdcProduction = placement('PDC', 'pdc-production', 'Production');
const realEstate = placement('AN', 'property', 'Property Services');
const sharedPsa = placement('PSA', 'shared-service', 'Customer Service');
const sharedPdc = placement('PDC', 'shared-service', 'Customer Service');

function row(
  employeeId: string,
  employeeName: string,
  placement: ShortcutPlacement,
  employeeRole: ShortcutRosterRow['employeeRole'] = 'EMPLOYEE',
): ShortcutRosterRow {
  return { employeeId, employeeName, placement, employeeRole };
}

function fixture(
  role: Actor['role'],
  locations: ShortcutPlacement[],
  rows: ShortcutRosterRow[],
) {
  const actor: Actor = {
    id: 'actor-uuid',
    role,
    display_name: 'Sender',
    email: 'sender@example.test',
    auth_version: 12,
  };
  const expectedActor: ShortcutActor = {
    userId: actor.id,
    role: role as ShortcutActor['role'],
    authVersion: 12,
  };
  const scopes: WorkScope[] = [
    ...new Set(locations.map(({ companyId }) => companyId)),
  ].map((companyId) => ({
    companyId,
    companyName: 'Fixture',
    employeeId: role === 'ADMIN' ? null : 'sender-employee',
  }));
  const manager = { query: jest.fn() };
  const allCompanies = jest.fn(async (_number, read) =>
    Promise.all(scopes.map((scope) => read(manager, scope, actor))),
  );
  const scoped = jest.fn(async (_number, companyId, read) =>
    read(
      manager,
      scopes.find((scope) => scope.companyId === companyId),
      actor,
    ),
  );
  const placements = jest.fn(
    async (_manager, scope: WorkScope, code: ShortcutCode | null) => {
      const available = locations.filter(
        (item) =>
          item.companyId === scope.companyId && (!code || code === item.code),
      );
      return { available: available.length > 0, placements: available };
    },
  );
  const roster = jest
    .fn<
      Promise<{ complete: boolean; rows: ShortcutRosterRow[] }>,
      [unknown, WorkScope, readonly ShortcutPlacement[]]
    >()
    .mockResolvedValue({ complete: true, rows });
  const service = new WhatsAppTaskShortcutService(
    { allCompanies, scoped } as unknown as WhatsAppDashboardAccessService,
    { placements, roster } as unknown as WhatsAppTaskShortcutScopeService,
  );
  return {
    actor,
    expectedActor,
    allCompanies,
    scoped,
    placements,
    roster,
    manager,
    resolve: (body: string) => service.resolve({ number, body, timestamp }),
  };
}

describe('WhatsApp shortcut resolution', () => {
  it.each([
    [
      'PSA Amit TASK Pack 200 sarees by 6 PM',
      production,
      'Amit Sharma',
      'EMPLOYEE',
    ],
    [
      'psa Amit Supervisor task Pack 200 sarees by 6 PM',
      production,
      'Amit Sharma',
      'SUPERVISOR',
    ],
    [
      'PSA Production Amit TASK Pack 200 sarees',
      production,
      'Amit Sharma',
      'EMPLOYEE',
    ],
    [
      'PSA Production Supervisor Amit TASK Pack 200 sarees',
      production,
      'Amit Sharma',
      'SUPERVISOR',
    ],
    [
      'PSA Supervisor Production Amit TASK Pack 200 sarees',
      production,
      'Amit Sharma',
      'SUPERVISOR',
    ],
    [
      'PSA Amit Supervisor Production TASK Pack 200 sarees',
      production,
      'Amit Sharma',
      'SUPERVISOR',
    ],
    [
      'PSA, Customer Service, Amit Sharma TASK Pack 200 sarees',
      sharedPsa,
      'Amit Sharma',
      'EMPLOYEE',
    ],
    [
      'PDC Rahul TASK Check pending stock by tomorrow 5 PM',
      pdcProduction,
      'Rahul Soni',
      'EMPLOYEE',
    ],
    [
      'AN Suresh TASK Prepare property agreement by 10 December',
      realEstate,
      'Suresh Rao',
      'EMPLOYEE',
    ],
  ] as const)(
    'resolves %s to its eligible UUID and placement',
    async (body, location, name, role) => {
      const { resolve, expectedActor, scoped, roster, manager } = fixture(
        'ADMIN',
        [location],
        [row('employee-id', name, location, role)],
      );
      const result = await resolve(body);
      expect(result).toMatchObject({
        kind: 'EXACT_SINGLE',
        actor: expectedActor,
        matchMethod: 'EXACT',
        candidates: [
          {
            employeeId: 'employee-id',
            employeeName: name,
            employeeRole: role,
            placements: [location],
          },
        ],
      });
      expect(scoped).toHaveBeenCalledWith(
        number,
        location.companyId,
        expect.any(Function),
      );
      expect(roster.mock.calls[0][2]).toEqual([location]);
      expect(manager.query).not.toHaveBeenCalled();
    },
  );

  it('carries the exact deadline, display value, and trimmed title without a deadline suffix', async () => {
    const { resolve } = fixture(
      'ADMIN',
      [production],
      [row('one', 'Amit Sharma', production)],
    );
    await expect(
      resolve('PSA Amit TASK Pack  200 sarees by 6 PM'),
    ).resolves.toMatchObject({
      kind: 'EXACT_SINGLE',
      title: 'Pack  200 sarees',
      dueAt: '2026-12-05T12:30:00.000Z',
      dueDisplay: '5 Dec 2026, 6:00 PM',
    });
    await expect(resolve('PSA Amit TASK Pack by hand')).resolves.toMatchObject({
      kind: 'EXACT_SINGLE',
      title: 'Pack by hand',
      dueAt: null,
      dueDisplay: null,
      isImportant: false,
    });
    await expect(
      resolve('PSA Amit TASK [Important] Pack by hand'),
    ).resolves.toMatchObject({
      kind: 'EXACT_SINGLE',
      title: 'Pack by hand',
      isImportant: true,
    });
  });

  it('rejects missing task text and invalid deadlines before looking up the sender', async () => {
    const { resolve, allCompanies } = fixture('ADMIN', [production], []);
    await expect(resolve('PSA Amit TASK by 6 PM')).resolves.toMatchObject({
      kind: 'MISSING_TASK_TEXT',
    });
    await expect(
      resolve('PSA Amit TASK Finish by 31 February'),
    ).resolves.toMatchObject({ kind: 'INVALID_DEADLINE' });
    expect(allCompanies).not.toHaveBeenCalled();
  });

  it('returns role and department validation outcomes without exposing candidate details', async () => {
    const { resolve, roster } = fixture('ADMIN', [production], []);
    await expect(
      resolve('PSA Amit role=Admin TASK Pack'),
    ).resolves.toMatchObject({ kind: 'INVALID_ROLE' });
    await expect(
      resolve('PSA Amit department="Unknown Department" TASK Pack'),
    ).resolves.toMatchObject({ kind: 'INVALID_DEPARTMENT' });
    await expect(resolve('PSA Amit Admin TASK Pack')).resolves.toMatchObject({
      kind: 'INVALID_ROLE',
    });
    expect(roster).toHaveBeenCalledTimes(1);
  });

  it('reports competing literal name and role-qualified interpretations', async () => {
    const { resolve } = fixture(
      'ADMIN',
      [production],
      [
        row('one', 'Amit Supervisor', production),
        row('two', 'Amit Sharma', production, 'SUPERVISOR'),
      ],
    );
    await expect(
      resolve('PSA Amit Supervisor TASK Pack'),
    ).resolves.toMatchObject({ kind: 'AMBIGUOUS_COMMAND' });
    await expect(
      resolve('PSA Amit role=Supervisor TASK Pack'),
    ).resolves.toMatchObject({
      kind: 'EXACT_SINGLE',
      candidates: [{ employeeId: 'two' }],
    });
    await expect(
      resolve('PSA "Amit Supervisor" TASK Pack'),
    ).resolves.toMatchObject({
      kind: 'EXACT_SINGLE',
      candidates: [{ employeeId: 'one' }],
    });
  });

  it('reports identical shared and shop-specific department labels before roster lookup', async () => {
    const shared = placement('PSA', 'shared-production', 'Production');
    const { resolve, roster } = fixture(
      'ADMIN',
      [production, shared],
      [row('one', 'Amit', production)],
    );
    await expect(
      resolve('PSA Production Amit TASK Pack'),
    ).resolves.toMatchObject({ kind: 'AMBIGUOUS_SCOPE' });
    await expect(
      resolve('PSA "Amit Sharma" department=Production TASK Pack'),
    ).resolves.toMatchObject({ kind: 'AMBIGUOUS_SCOPE' });
    expect(roster).not.toHaveBeenCalled();
  });

  it('keeps one Admin candidate’s multiple placements as clarification evidence', async () => {
    const { resolve } = fixture(
      'ADMIN',
      [production, sales],
      [row('one', 'Amit', production), row('one', 'Amit', sales)],
    );
    await expect(resolve('PSA Amit TASK Pack')).resolves.toMatchObject({
      kind: 'AMBIGUOUS_PLACEMENT',
      candidates: [{ employeeId: 'one', placements: [production, sales] }],
    });
    await expect(
      resolve('PSA Production Amit TASK Pack'),
    ).resolves.toMatchObject({
      kind: 'EXACT_SINGLE',
      candidates: [{ employeeId: 'one', placements: [production] }],
    });
  });

  it('filters role, company, shop and department before matching', async () => {
    const { resolve } = fixture(
      'ADMIN',
      [production, sales],
      [
        row('one', 'Amit', production, 'SUPERVISOR'),
        row('two', 'Amit', production),
        row('three', 'Amit', sales, 'SUPERVISOR'),
        row('four', 'Amit', pdcProduction, 'SUPERVISOR'),
        row('five', 'Amit', realEstate, 'SUPERVISOR'),
      ],
    );
    await expect(
      resolve('PSA Amit role=Supervisor department=Production TASK Pack'),
    ).resolves.toMatchObject({
      kind: 'EXACT_SINGLE',
      candidates: [{ employeeId: 'one' }],
    });
  });

  it('runs exact matching across interpretations before any fuzzy alternative', async () => {
    const { resolve } = fixture(
      'ADMIN',
      [production],
      [
        row('exact', 'Production Rohitt', production),
        row('fuzzy', 'Rohit', production),
      ],
    );
    await expect(
      resolve('PSA Production Rohitt TASK Pack'),
    ).resolves.toMatchObject({ kind: 'AMBIGUOUS_COMMAND' });
  });

  it('retains authorized role and department filters when choosing a fuzzy candidate', async () => {
    const { resolve } = fixture(
      'ADMIN',
      [production, sales],
      [
        row('one', 'Rahul Soni', production, 'SUPERVISOR'),
        row('two', 'Rahul Soni', sales, 'SUPERVISOR'),
        row('three', 'Rahul Kumar', production),
      ],
    );
    await expect(
      resolve('PSA Production Supervisor Rahull TASK Pack'),
    ).resolves.toMatchObject({
      kind: 'FUZZY_SINGLE',
      candidates: [{ employeeId: 'one', score: expect.any(Number) }],
    });
  });

  it('asks for clarification when two plausible interpretations have different fuzzy candidates', async () => {
    const compound = placement('PSA', 'sales-employee', 'Sales Employee');
    const { resolve } = fixture(
      'ADMIN',
      [sales, compound],
      [
        row('one', 'Amith Rao', sales),
        row('two', 'Amiti Rao', compound, 'SUPERVISOR'),
      ],
    );
    await expect(
      resolve('PSA Sales Employee Amit TASK Pack'),
    ).resolves.toMatchObject({ kind: 'AMBIGUOUS_COMMAND' });
  });

  it.each([production, pdcProduction, realEstate])(
    'authorizes a Supervisor with one department in $code',
    async (location) => {
      const { resolve } = fixture(
        'SUPERVISOR',
        [location],
        [
          row('employee', 'Amit Sharma', location),
          row('supervisor', 'Amit Singh', location, 'SUPERVISOR'),
        ],
      );
      await expect(resolve('Amit TASK Pack')).resolves.toMatchObject({
        kind: 'EXACT_SINGLE',
        candidates: [{ employeeId: 'employee', placements: [location] }],
      });
    },
  );

  it('requires a shared-department Supervisor to clarify the shop, then accepts either shop', async () => {
    const { resolve, roster } = fixture(
      'SUPERVISOR',
      [sharedPsa, sharedPdc],
      [row('one', 'Amit', sharedPsa), row('one', 'Amit', sharedPdc)],
    );
    await expect(resolve('Amit TASK Pack')).resolves.toMatchObject({
      kind: 'AMBIGUOUS_SCOPE',
    });
    expect(roster).not.toHaveBeenCalled();
    for (const location of [sharedPsa, sharedPdc]) {
      await expect(
        resolve(`Amit shop=${location.code} TASK Pack`),
      ).resolves.toMatchObject({
        kind: 'EXACT_SINGLE',
        candidates: [{ employeeId: 'one', placements: [location] }],
      });
    }
  });

  it('requires an explicit department if a Supervisor has several possible departments', async () => {
    const { resolve, roster } = fixture(
      'SUPERVISOR',
      [production, sales, realEstate],
      [row('one', 'Amit', production)],
    );
    await expect(resolve('Amit Production TASK Pack')).resolves.toMatchObject({
      kind: 'AMBIGUOUS_SCOPE',
    });
    expect(roster).not.toHaveBeenCalled();
    await expect(
      resolve('Amit department=Production TASK Pack'),
    ).resolves.toMatchObject({ kind: 'EXACT_SINGLE' });
  });

  it('rejects wrong role, inaccessible company or shop, and spoofed scope prefixes before roster access', async () => {
    const admin = fixture('ADMIN', [production], []);
    await expect(admin.resolve('AN Amit TASK Pack')).resolves.toMatchObject({
      kind: 'UNAUTHORIZED',
    });
    await expect(admin.resolve('Amit TASK Pack')).resolves.toMatchObject({
      kind: 'INVALID_COMMAND',
    });
    const supervisor = fixture('SUPERVISOR', [production], []);
    await expect(
      supervisor.resolve('Amit shop=PDC TASK Pack'),
    ).resolves.toMatchObject({ kind: 'UNAUTHORIZED' });
    await expect(
      supervisor.resolve('PSA Amit TASK Pack'),
    ).resolves.toMatchObject({ kind: 'INVALID_COMMAND' });
    const employee = fixture('EMPLOYEE', [production], []);
    await expect(employee.resolve('Amit TASK Pack')).resolves.toMatchObject({
      kind: 'UNAUTHORIZED',
    });
    expect(admin.roster).not.toHaveBeenCalled();
    expect(supervisor.roster).not.toHaveBeenCalled();
    expect(employee.roster).not.toHaveBeenCalled();
  });

  it('rejects changed identity or membership during the scoped recheck', async () => {
    const scenario = fixture(
      'ADMIN',
      [production],
      [row('one', 'Amit', production)],
    );
    scenario.scoped.mockRejectedValueOnce(
      new ForbiddenException(`Unavailable ${number}`),
    );
    const rejected = await scenario.resolve('PSA Amit TASK Pack');
    expect(rejected.kind).toBe('UNAUTHORIZED');
    expect(JSON.stringify(rejected)).not.toContain(number);
    scenario.scoped.mockImplementationOnce(async (_number, _company, read) =>
      read(
        scenario.manager,
        { companyId: production.companyId, employeeId: null },
        { ...scenario.actor, auth_version: 13 },
      ),
    );
    await expect(scenario.resolve('PSA Amit TASK Pack')).resolves.toMatchObject(
      { kind: 'UNAUTHORIZED' },
    );
    expect(scenario.roster).not.toHaveBeenCalled();
  });

  it('refuses a partial roster even when the returned row is an exact match', async () => {
    const { resolve, roster } = fixture('ADMIN', [production], []);
    roster.mockResolvedValueOnce({
      complete: false,
      rows: [row('one', 'Amit', production)],
    });
    await expect(resolve('PSA Amit TASK Pack')).resolves.toMatchObject({
      kind: 'INCOMPLETE_ROSTER',
    });
  });
});
