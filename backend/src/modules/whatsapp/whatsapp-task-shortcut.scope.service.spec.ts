import type { WorkScope } from '../core/core.service';
import { WhatsAppTaskShortcutScopeService } from './whatsapp-task-shortcut.scope.service';
import type { ShortcutPlacement } from './whatsapp-task-shortcut.types';

const realEstate = '00000000-0000-4000-8000-000000000001';
const sareeArts = '00000000-0000-4000-8000-000000000002';
const psa = '00000000-0000-4000-8000-000000000003';
const pdc = '00000000-0000-4000-8000-000000000004';
const shared = '00000000-0000-4000-8000-000000000005';
const psaDepartment = '00000000-0000-4000-8000-000000000006';
const pdcDepartment = '00000000-0000-4000-8000-000000000007';
const recipient = '00000000-0000-4000-8000-000000000008';
const supervisor = '00000000-0000-4000-8000-000000000009';
const anDepartment = '00000000-0000-4000-8000-000000000010';

const anPlacement: ShortcutPlacement = {
  code: 'AN',
  companyCode: 'AN',
  companyId: realEstate,
  shopCode: null,
  shopId: null,
  departmentName: 'Property Services',
  departmentId: anDepartment,
};
const psaPlacement: ShortcutPlacement = {
  code: 'PSA',
  companyCode: 'SAREE ARTS',
  companyId: sareeArts,
  shopCode: 'PSA',
  shopId: psa,
  departmentName: 'Production',
  departmentId: psaDepartment,
};
const pdcPlacement: ShortcutPlacement = {
  ...psaPlacement,
  code: 'PDC',
  shopCode: 'PDC',
  shopId: pdc,
  departmentId: pdcDepartment,
};
const sharedPsa = { ...psaPlacement, departmentId: shared };
const sharedPdc = { ...pdcPlacement, departmentId: shared };

const adminScope = (companyId: string): WorkScope => ({
  companyId,
  companyName: 'Display name is irrelevant to authorization',
  employeeId: null,
});

const supervisorScope = (supervisorDepartmentIds: string[]): WorkScope => ({
  ...adminScope(sareeArts),
  employeeId: supervisor,
  supervisorDepartmentIds,
});

const candidate = {
  employeeId: recipient,
  employeeName: 'Amit Sharma',
  employeeRole: 'EMPLOYEE',
} as const;

describe('WhatsApp task shortcut scope and roster queries', () => {
  const service = new WhatsAppTaskShortcutScopeService();

  it.each([
    { code: 'AN', companyId: realEstate, placements: [anPlacement] },
    {
      code: 'PSA',
      companyId: sareeArts,
      placements: [psaPlacement, sharedPsa],
    },
    {
      code: 'PDC',
      companyId: sareeArts,
      placements: [pdcPlacement, sharedPdc],
    },
  ] as const)(
    'binds the Admin department lookup to $code and the active company UUID',
    async ({ code, companyId, placements }) => {
      const query = jest.fn().mockResolvedValue(placements);

      await expect(
        service.placements({ query }, adminScope(companyId), code),
      ).resolves.toEqual({ available: true, placements });

      expect(query).toHaveBeenCalledTimes(1);
      const [[sql, parameters]] = query.mock.calls;
      expect(parameters).toEqual([companyId, code, null]);
      expect(sql).toContain("c.is_active AND c.whatsapp_prefix = 'AN'");
      expect(sql).toContain('NOT c.allows_subcategories');
      expect(sql).toContain("s.code IN ('PSA', 'PDC')");
      expect(sql).toContain('sibling.company_id = c.id');
      expect(sql).toContain('sibling.code <> s.code');
      expect(sql).toContain('d.company_id = l.company_id AND d.is_active');
      expect(sql).toContain(
        'd.subcategory_id IS NULL OR d.subcategory_id = l.shop_id',
      );
      expect(sql).toContain('l.code = $2');
      expect(sql).not.toContain('public.employees');
    },
  );

  it.each([
    { departments: [psaDepartment], placements: [psaPlacement] },
    { departments: [pdcDepartment], placements: [pdcPlacement] },
    { departments: [shared], placements: [sharedPdc, sharedPsa] },
    {
      departments: [psaDepartment, pdcDepartment, shared],
      placements: [pdcPlacement, sharedPdc, psaPlacement, sharedPsa],
    },
  ])(
    'looks up active placements for the Supervisor’s managed department UUIDs',
    async ({ departments, placements }) => {
      const query = jest.fn().mockResolvedValue(placements);

      await expect(
        service.placements({ query }, supervisorScope(departments), null),
      ).resolves.toEqual({ available: true, placements });

      const [[sql, parameters]] = query.mock.calls;
      expect(parameters).toEqual([sareeArts, null, departments]);
      expect(sql).toContain('d.id = ANY($3::uuid[])');
      expect(sql).not.toContain('public.employees');
    },
  );

  it('distinguishes an unavailable code from a valid location with no active departments', async () => {
    const unavailable = jest.fn().mockResolvedValue([]);
    await expect(
      service.placements({ query: unavailable }, adminScope(realEstate), 'PSA'),
    ).resolves.toEqual({ available: false, placements: [] });

    const noDepartments = jest
      .fn()
      .mockResolvedValue([
        { ...psaPlacement, departmentId: null, departmentName: null },
      ]);
    await expect(
      service.placements({ query: noDepartments }, supervisorScope([]), null),
    ).resolves.toEqual({ available: true, placements: [] });
  });

  it('rejects a code supplied by a Supervisor and requests from a regular Employee scope', async () => {
    const query = jest.fn();
    const employee = { ...adminScope(sareeArts), employeeId: recipient };
    await expect(
      service.placements({ query }, supervisorScope([shared]), 'PSA'),
    ).resolves.toMatchObject({ available: false });
    await expect(
      service.placements({ query }, employee, 'PSA'),
    ).resolves.toMatchObject({
      available: false,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('queries only the selected company, effective shop and department pairs', async () => {
    const query = jest.fn().mockResolvedValue([
      {
        ...psaPlacement,
        employeeId: null,
        employeeName: null,
        employeeRole: null,
      },
      { ...sharedPsa, ...candidate },
    ]);

    await expect(
      service.roster({ query }, adminScope(sareeArts), [
        psaPlacement,
        sharedPsa,
      ]),
    ).resolves.toEqual({
      complete: true,
      rows: [{ ...candidate, placement: sharedPsa }],
    });

    expect(query).toHaveBeenCalledTimes(1);
    const [[sql, parameters]] = query.mock.calls;
    expect(parameters).toEqual([
      sareeArts,
      null,
      ['PSA', 'PSA'],
      [psaDepartment, shared],
      [psa, psa],
    ]);
    expect(sql).toContain(
      's.code = l.code AND s.shop_id IS NOT DISTINCT FROM l.shop_id',
    );
    expect(sql).toContain('d.id = s.department_id AND d.is_active');
    expect(sql).toContain(
      'd.subcategory_id IS NULL OR d.subcategory_id = l.shop_id',
    );
    expect(sql).toContain('d.id = ANY($2::uuid[])');
    expect(sql).toContain(
      'p.company_id = $1 AND p.department_id = d.department_id',
    );
    expect(sql).toContain("m.role = 'EMPLOYEE' AND m.is_active");
    expect(sql).toContain(
      "m.role = p.role AND m.role = 'SUPERVISOR' AND m.is_active",
    );
    expect(sql).toContain('u.role = t.role AND u.is_active');
    expect(sql).toContain(
      'e.company_id = $1 AND e.id = t.employee_id AND e.is_active',
    );
    expect(sql).not.toMatch(
      /\b(?:LIMIT|OFFSET|INSERT|UPDATE|DELETE)\b|whatsapp_number/i,
    );
  });

  it('preserves a shared Employee’s distinct effective shop placements', async () => {
    const query = jest.fn().mockResolvedValue([
      { ...sharedPdc, ...candidate },
      { ...sharedPsa, ...candidate },
    ]);

    await expect(
      service.roster({ query }, supervisorScope([shared]), [
        sharedPdc,
        sharedPsa,
      ]),
    ).resolves.toEqual({
      complete: true,
      rows: [
        { ...candidate, placement: sharedPdc },
        { ...candidate, placement: sharedPsa },
      ],
    });

    const [[sql, parameters]] = query.mock.calls;
    expect(parameters).toEqual([
      sareeArts,
      [shared],
      ['PDC', 'PSA'],
      [shared, shared],
      [pdc, psa],
    ]);
    expect(sql).toContain('WHERE $2::uuid[] IS NULL');
  });

  it('marks the scan incomplete when an authorized placement changes before the roster read', async () => {
    const query = jest.fn().mockResolvedValue([{ ...sharedPsa, ...candidate }]);

    await expect(
      service.roster({ query }, supervisorScope([shared]), [
        sharedPsa,
        sharedPdc,
      ]),
    ).resolves.toMatchObject({ complete: false });
  });

  it('rejects cross-company roster placements before issuing a query', async () => {
    const query = jest.fn();

    await expect(
      service.roster({ query }, adminScope(realEstate), [psaPlacement]),
    ).resolves.toEqual({ complete: false, rows: [] });
    expect(query).not.toHaveBeenCalled();
  });

  it('revalidates the recipient UUID, active roster and exact shop inside the write transaction', async () => {
    const query = jest
      .fn()
      .mockResolvedValue([{ name: 'Current registered name' }]);
    const actorId = recipient;
    await expect(
      service.lockedRecipient(
        { query },
        supervisorScope([shared]),
        actorId,
        sharedPdc,
        candidate.employeeId,
        'EMPLOYEE',
      ),
    ).resolves.toEqual({ name: 'Current registered name' });
    const [[sql, bindings]] = query.mock.calls;
    expect(bindings).toEqual([
      sareeArts,
      'PDC',
      pdc,
      shared,
      candidate.employeeId,
      'EMPLOYEE',
      actorId,
    ]);
    expect(sql).toContain('l.shop_id IS NOT DISTINCT FROM $3::uuid');
    expect(sql).toContain('d.id = $4 AND d.is_active');
    expect(sql).toContain('e.id = $5');
    expect(sql).toContain('e.whatsapp_number IS NOT NULL');
    expect(sql).toContain('m.role = $6 AND m.is_active');
    expect(sql).toContain('u.role = m.role AND u.is_active');
    expect(sql).toContain('s.supervisor_user_id = $7 FOR SHARE OF s');
    expect(sql).toContain('p.employee_id = e.id FOR SHARE OF p');
    expect(sql).toContain('FOR SHARE OF d, e, m, u');
    expect(sql).not.toMatch(/(?:lower\(|btrim\()e\.name|ILIKE/iu);
  });

  it('rejects an unavailable Supervisor department, Supervisor assignee or foreign placement before querying', async () => {
    const query = jest.fn();
    const args = { query };
    await expect(
      service.lockedRecipient(
        args,
        supervisorScope([psaDepartment]),
        recipient,
        sharedPdc,
        candidate.employeeId,
        'EMPLOYEE',
      ),
    ).resolves.toBeUndefined();
    await expect(
      service.lockedRecipient(
        args,
        supervisorScope([shared]),
        recipient,
        sharedPdc,
        candidate.employeeId,
        'SUPERVISOR',
      ),
    ).resolves.toBeUndefined();
    await expect(
      service.lockedRecipient(
        args,
        adminScope(realEstate),
        recipient,
        sharedPdc,
        candidate.employeeId,
        'EMPLOYEE',
      ),
    ).resolves.toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });
});
