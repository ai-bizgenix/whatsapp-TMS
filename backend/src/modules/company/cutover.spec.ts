import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { scryptSync } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import type { DataSource, EntityManager } from 'typeorm';
import { AppModule } from '../../app.module';
import { CoreService, type Actor } from '../core/core.service';
import { hashPassword } from '../auth/credentials';
import { TaskService } from '../task/task.service';
import { TaskController } from '../task/task.controller';
import { DashboardService } from '../dashboard/dashboard.service';
import { ReportService } from '../report/report.service';
import { WhatsAppController } from '../whatsapp/whatsapp.controller';
import { CompanyService } from './company.service';
import { OwnerController } from './company.controller';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const user = '5d011beb-70e9-4dc8-adfd-86e9aac71e08';
const garment = '46d105f0-89d7-4bdf-a368-cf7512fa3a89';
const realEstate = '6918ff78-e2ad-4f03-ba0b-da2f12665e4f';
const employeeId = '4050708d-d20b-4df6-93b1-83dd99778a04';
const secondOwnerId = '470ba74d-97db-40d4-859a-eea149af1e43';
const owner: Actor = {
  id: user,
  display_name: 'Owner',
  email: 'owner@tms.invalid',
  role: 'ADMIN',
  auth_version: 1,
};
const employee: Actor = { ...owner, role: 'EMPLOYEE' };
const secondOwner: Actor = {
  ...owner,
  id: secondOwnerId,
  display_name: 'Second Owner',
};
const newOwnerDraft = {
  name: secondOwner.display_name,
  email: 'second@tms.invalid',
  whatsappNumber: '+919000000002',
  password: 'synthetic-password',
  companyIds: [garment, garment],
  role: 'EMPLOYEE',
};

function membershipRows(companyId: string, linkedEmployee: string | null) {
  return [
    [{ company_id: companyId }],
    [{ companyId, companyName: 'Company', employeeId: linkedEmployee }],
  ];
}

function mockDatabase(rows: unknown[][]) {
  const statements = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
    async () => rows.shift() ?? [],
  );
  const transaction = jest.fn(
    async (operation: (manager: EntityManager) => Promise<unknown>) =>
      operation({ query: statements } as unknown as EntityManager),
  );
  const core = new CoreService();
  jest
    .spyOn(core, 'db')
    .mockResolvedValue({ transaction } as unknown as DataSource);
  return { core, statements, transaction };
}

test('registers Companies and WhatsApp with the existing application modules', async () => {
  const module = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  expect(module.get(CompanyService)).toBeInstanceOf(CompanyService);
  expect(module.get(WhatsAppController)).toBeInstanceOf(WhatsAppController);
  expect(module.get(OwnerController)).toBeInstanceOf(OwnerController);
  await module.close();
});

test('Owner creation hashes credentials and grants each selected company once in the same transaction', async () => {
  const saved = {
    id: secondOwnerId,
    name: 'Second Owner',
    email: newOwnerDraft.email,
    role: 'ADMIN',
    active: true,
    whatsappNumber: newOwnerDraft.whatsappNumber,
  };
  const { core, statements, transaction } = mockDatabase([
    [{ company_id: garment }, { company_id: realEstate }],
    [{ id: garment, name: 'Garment' }],
    [saved],
    [],
  ]);
  jest.spyOn(core, 'actor').mockResolvedValue(owner);
  const controller = new OwnerController(core, new CompanyService(core));
  await expect(controller.create('mock', newOwnerDraft)).resolves.toEqual({
    ...saved,
    companies: [{ id: garment, name: 'Garment' }],
  });
  expect(transaction).toHaveBeenCalledTimes(1);
  expect(statements.mock.calls[2][0]).toContain("'ADMIN'");
  await expect(
    bcrypt.compare(
      newOwnerDraft.password,
      String(statements.mock.calls[2][1]?.[2]),
    ),
  ).resolves.toBe(true);
  expect(
    statements.mock.calls.filter(([sql]) =>
      sql.includes('INSERT INTO public.company_memberships'),
    ),
  ).toEqual([[expect.stringContaining("'ADMIN'"), [garment, secondOwnerId]]]);
});

test('Owner directory exposes only shared companies and Employees cannot manage Owners', async () => {
  const { core, statements } = mockDatabase([
    [{ company_id: garment }],
    [
      {
        id: secondOwnerId,
        name: 'Second Owner',
        email: newOwnerDraft.email,
        role: 'ADMIN',
        active: true,
        whatsappNumber: null,
        companyName: 'Garment',
      },
    ],
  ]);
  const authenticate = jest.spyOn(core, 'actor').mockResolvedValue(employee);
  const controller = new OwnerController(core, new CompanyService(core));
  await expect(controller.list('mock')).rejects.toBeInstanceOf(
    ForbiddenException,
  );
  await expect(controller.create('mock', newOwnerDraft)).rejects.toBeInstanceOf(
    ForbiddenException,
  );
  expect(statements).not.toHaveBeenCalled();
  authenticate.mockResolvedValue(owner);
  await expect(controller.list('mock')).resolves.toMatchObject([
    { id: secondOwnerId, companies: [{ id: garment, name: 'Garment' }] },
  ]);
  expect(statements.mock.calls[1]).toEqual([
    expect.stringContaining("m.company_id = $1 AND m.role = 'ADMIN'"),
    [garment, null],
  ]);
  const unauthorized = mockDatabase([[{ company_id: garment }]]);
  await expect(
    new CompanyService(unauthorized.core).addOwner(owner, {
      ...newOwnerDraft,
      companyIds: [realEstate],
    }),
  ).rejects.toBeInstanceOf(ForbiddenException);
  expect(unauthorized.statements).toHaveBeenCalledTimes(1);
});

test('task creation sets Assigned By from the authenticated Owner and returns their name', async () => {
  const { core, statements } = mockDatabase([
    ...membershipRows(garment, null),
    [{ id: employeeId }],
    [{ importanceAvailable: true }],
    [{ id: user, referenceId: 'TSK-ABC123' }],
    [],
    [],
    [],
    [{ importanceAvailable: true }],
    [
      {
        id: user,
        referenceId: 'TSK-ABC123',
        assignedByName: secondOwner.display_name,
      },
    ],
  ]);
  jest.spyOn(core, 'actor').mockResolvedValue(secondOwner);
  const body = {
    title: 'Check stock',
    dueDate: '2026-11-20',
    assignedEmployeeIds: [employeeId],
    assigned_by: owner.id,
  };
  await expect(
    new TaskService(core).create('mock', garment, body),
  ).resolves.toMatchObject({ assignedByName: secondOwner.display_name });
  expect(
    statements.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO public.tasks'),
    ),
  ).toEqual([
    expect.stringMatching(
      /assigned_by, original_assigner_user_id, department_id, reference_id, shop_id, is_important, status, started_at\)\s+VALUES \(\$1, \$2, .*\$2, \$2, \$10, \$11, \(SELECT subcategory_id .*?\), \$12,/s,
    ),
    expect.arrayContaining([secondOwnerId, garment, false]),
  ]);
  expect(
    statements.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO public.tasks'),
    )?.[0],
  ).toContain('ON CONFLICT (reference_id) DO NOTHING');
  expect(
    statements.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO public.task_assignment_history'),
    ),
  ).toEqual([
    expect.stringContaining('INSERT INTO public.task_assignment_history'),
    [garment, user, secondOwnerId, [], [employeeId], null],
  ]);
  expect(
    statements.mock.calls.find(([sql]) => sql.includes('WITH state AS')),
  ).toEqual([
    expect.stringContaining('UPDATE public.tasks t SET'),
    [garment, user, true],
  ]);
  const read = statements.mock.lastCall?.[0];
  expect(read).toContain('assigning_owner.display_name AS "assignedByName"');
  expect(read).toContain('t.company_id = $1');
});

test.each([
  ['Garment', garment, realEstate],
  ['Real Estate', realEstate, garment],
])(
  'an Employee from %s cannot choose the other company or override it in a payload',
  async (_name, ownCompany, foreignCompany) => {
    const { core, statements } = mockDatabase([
      [{ company_id: ownCompany }],
      ...membershipRows(ownCompany, employeeId),
      [{ reschedulesAvailable: true }],
      [], // Scoped hierarchy lock.
      [], // No assignment belonging to this employee.
    ]);
    jest.spyOn(core, 'actor').mockResolvedValue(employee);
    const tasks = new TaskController(new TaskService(core));
    await expect(tasks.list('mock', foreignCompany, {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(statements).toHaveBeenCalledTimes(1);

    const payload = {
      action: 'PROGRESS',
      note: 'Scoped update',
      company_id: foreignCompany,
      employee_id: user,
    };
    await expect(
      tasks.progress('mock', ownCompany, user, payload),
    ).rejects.toThrow('Task not found.');
    expect(statements).toHaveBeenCalledWith(
      expect.stringContaining('pg_advisory_xact_lock'),
      [ownCompany],
    );
    expect(statements.mock.lastCall).toEqual([
      expect.stringContaining(
        'company_id = $1 AND task_id = $2 AND employee_id = $3',
      ),
      [ownCompany, user, employeeId],
    ]);
    expect(statements).toHaveBeenCalledTimes(6);
  },
);

test('requires explicit company selection when an Owner has multiple companies', async () => {
  const { core } = mockDatabase([
    [{ company_id: garment }, { company_id: realEstate }],
  ]);
  await expect(
    core.scoped(owner, undefined, true, jest.fn()),
  ).rejects.toBeInstanceOf(ForbiddenException);
});

test('malformed login input is rejected before querying accounts', async () => {
  const { core, transaction } = mockDatabase([]);
  for (const [email, password] of [
    [[], 'password'],
    ['bad\0@tms.invalid', 'password'],
    ['owner@tms.invalid', {}],
  ]) {
    await expect(core.login(email, password)).rejects.toThrow(
      'Invalid email or password.',
    );
  }
  expect(core.db).not.toHaveBeenCalled();
  expect(transaction).not.toHaveBeenCalled();
});

test('an Owner can list and switch between both authorized companies', async () => {
  const ids = [{ company_id: garment }, { company_id: realEstate }];
  const { core, statements } = mockDatabase([
    ids,
    [
      {
        id: garment,
        name: 'Garment',
        is_active: true,
        departments: ['Operations'],
      },
    ],
    [{ id: realEstate, name: 'Real Estate', is_active: true, departments: [] }],
    ids,
    [{ companyId: garment, companyName: 'Garment', employeeId: null }],
    ids,
    [{ companyId: realEstate, companyName: 'Real Estate', employeeId: null }],
  ]);
  await expect(new CompanyService(core).list(owner)).resolves.toMatchObject([
    { id: garment, departments: ['Operations'] },
    { id: realEstate, departments: [] },
  ]);
  expect(statements).toHaveBeenCalledTimes(3);
  const current = (_manager: EntityManager, scope: { companyId: string }) =>
    Promise.resolve(scope.companyId);
  await expect(core.scoped(owner, garment, true, current)).resolves.toBe(
    garment,
  );
  await expect(core.scoped(owner, realEstate, true, current)).resolves.toBe(
    realEstate,
  );
  expect(statements.mock.calls[0]).toEqual([
    expect.stringContaining('m.is_active'),
    [owner.id, 'ADMIN', owner.auth_version],
  ]);
});

test('an Employee is bound to one company and the linked directory identity', async () => {
  const { core, statements } = mockDatabase(
    membershipRows(garment, employeeId),
  );
  await expect(
    core.scoped(employee, undefined, false, async (_manager, scope) => scope),
  ).resolves.toMatchObject({ companyId: garment, employeeId });
  expect(statements.mock.calls[1]).toEqual([
    expect.stringContaining('e.company_id = c.id'),
    [garment, employee.id, employee.auth_version, 'EMPLOYEE', false],
  ]);
});

test('inactive membership and missing active employee links cannot authorize scoped work', async () => {
  for (const rows of [
    [[]],
    [[{ company_id: garment }], []],
    membershipRows(garment, null),
  ]) {
    const { core } = mockDatabase(rows);
    const work = jest.fn();
    await expect(
      core.scoped(employee, garment, false, work),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(work).not.toHaveBeenCalled();
  }
});

test('session includes the Employee directory ID and company name and rejects a revoked membership', async () => {
  const { core } = mockDatabase([...membershipRows(garment, employeeId), []]);
  jest.spyOn(core, 'actor').mockResolvedValue(employee);
  await expect(core.getSession('mock')).resolves.toEqual({
    id: employeeId,
    name: employee.display_name,
    email: employee.email,
    roles: ['EMPLOYEE'],
    companyName: 'Company',
    companyId: garment,
    memberships: [{ companyId: garment, companyName: 'Company', employeeId }],
  });
  await expect(core.getSession('mock')).rejects.toThrow('Unauthorized');
});

test('Supervisor session and company picker skip department reads while task scope retains them', async () => {
  const supervisor: Actor = { ...employee, role: 'SUPERVISOR' };
  const { core, statements } = mockDatabase([
    ...membershipRows(garment, employeeId),
    ...membershipRows(garment, employeeId),
    ...membershipRows(garment, employeeId),
    [{ department_id: realEstate }],
  ]);
  jest.spyOn(core, 'actor').mockResolvedValue(supervisor);
  await expect(core.getSession('mock')).resolves.toMatchObject({
    id: employeeId,
    companyName: 'Company',
    roles: ['SUPERVISOR'],
  });
  expect(statements).toHaveBeenCalledTimes(2);
  await expect(
    new CompanyService(core).list(supervisor),
  ).resolves.toMatchObject([{ id: garment, departments: [] }]);
  expect(statements).toHaveBeenCalledTimes(4);
  await expect(
    core.scoped(
      supervisor,
      garment,
      false,
      async (_manager, scope) => scope.supervisorDepartmentIds,
    ),
  ).resolves.toEqual([realEstate]);
  expect(statements).toHaveBeenCalledTimes(7);
});

test('WhatsApp logs use the employee ID and verified company as query filters', async () => {
  const { core, statements } = mockDatabase([
    ...membershipRows(garment, employeeId),
    [],
  ]);
  jest.spyOn(core, 'actor').mockResolvedValue(employee);
  const reports = new ReportService(core);
  await expect(
    reports.getNotificationLogs('mock', undefined, {}),
  ).resolves.toMatchObject({
    items: [],
  });
  expect(statements).toHaveBeenLastCalledWith(
    expect.stringContaining(
      'WHERE company_id = $1 AND ($2::uuid IS NULL OR employee_id = $2)',
    ),
    [garment, employeeId],
  );
});

test('password change verifies the old password and increments the auth version', async () => {
  const oldPassword = 'original-test-password';
  const newPassword = 'replacement-test-password';
  const stored = { password_hash: await hashPassword(oldPassword) };
  const { core, statements } = mockDatabase([[stored], [stored], []]);
  jest.spyOn(core, 'actor').mockResolvedValue(owner);
  await expect(
    core.changePassword('mock', { currentPassword: 'wrong', newPassword }),
  ).rejects.toThrow('Current password is incorrect.');
  expect(statements).toHaveBeenCalledTimes(1);
  await expect(
    core.changePassword('mock', { currentPassword: oldPassword, newPassword }),
  ).resolves.toEqual({ success: true });
  expect(statements.mock.calls[1][1]).toEqual([owner.id, owner.auth_version]);
  expect(statements.mock.calls[2]).toEqual([
    expect.stringContaining('auth_version = auth_version + 1'),
    [owner.id, expect.stringMatching(/^\$2b\$12\$/)],
  ]);
  await expect(
    bcrypt.compare(newPassword, String(statements.mock.calls[2][1][1])),
  ).resolves.toBe(true);
});

test('incorrect bcrypt credentials cannot sign in', async () => {
  const core = new CoreService();
  const query = jest
    .fn()
    .mockResolvedValue([
      { ...owner, password_hash: await hashPassword('correct-password') },
    ]);
  jest.spyOn(core, 'db').mockResolvedValue({ query } as unknown as DataSource);
  await expect(core.login(owner.email, 'incorrect-password')).rejects.toThrow(
    'Invalid email or password.',
  );
  expect(query).toHaveBeenCalledTimes(1);
});

test('valid legacy scrypt credentials are upgraded safely on login', async () => {
  const original = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'offline-unit-test-session-signing-secret';
  try {
    const salt = '00'.repeat(16);
    const password = 'legacy-test-password';
    const legacy = salt + ':' + scryptSync(password, salt, 64).toString('hex');
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ ...owner, password_hash: legacy }])
      .mockResolvedValueOnce([{ id: owner.id }]);
    const core = new CoreService();
    jest
      .spyOn(core, 'db')
      .mockResolvedValue({ query } as unknown as DataSource);
    await expect(core.login(owner.email, password)).resolves.toMatchObject({
      data: { roles: ['ADMIN'] },
    });
    expect(query.mock.calls[1][0]).toContain(
      'password_hash = $3 AND auth_version = $4',
    );
    expect(query.mock.calls[1][1]).toEqual([
      owner.id,
      expect.stringMatching(/^\$2b\$12\$/),
      legacy,
      owner.auth_version,
    ]);
    await expect(
      bcrypt.compare(password, query.mock.calls[1][1][1]),
    ).resolves.toBe(true);
  } finally {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  }
});

test('an Employee with multiple memberships must select a company for scoped work', async () => {
  const { core, statements } = mockDatabase([
    [{ company_id: garment }, { company_id: realEstate }],
  ]);
  await expect(
    core.scoped(employee, undefined, false, jest.fn()),
  ).rejects.toBeInstanceOf(ForbiddenException);
  expect(statements).toHaveBeenCalledTimes(1);
});

test('a shared session resolves the employee identity for the requested company', async () => {
  const otherId = 'e3b91060-8c68-4db2-bbfb-97d5f87c54f7';
  const rows = [
    [{ company_id: garment }, { company_id: realEstate }],
    [{ companyId: garment, companyName: 'Garment', employeeId }],
    [
      {
        companyId: realEstate,
        companyName: 'Real Estate',
        employeeId: otherId,
      },
    ],
  ];
  const { core } = mockDatabase([...rows, ...rows]);
  jest.spyOn(core, 'actor').mockResolvedValue(employee);
  await expect(core.getSession('mock', realEstate)).resolves.toMatchObject({
    id: otherId,
    companyId: realEstate,
    companyName: 'Real Estate',
    memberships: [
      { companyId: garment, employeeId },
      { companyId: realEstate, employeeId: otherId },
    ],
  });
  await expect(core.getSession('mock', otherId)).rejects.toBeInstanceOf(
    ForbiddenException,
  );
});

test('employees cannot use Owner APIs and unsupported roles fail closed', async () => {
  const { core, statements } = mockDatabase([]);
  jest.spyOn(core, 'actor').mockResolvedValue(employee);
  await expect(
    new DashboardService(core).getDashboard('mock', garment),
  ).rejects.toBeInstanceOf(ForbiddenException);
  await expect(
    new CompanyService(core).get(employee, garment),
  ).rejects.toBeInstanceOf(ForbiddenException);
  await expect(
    core.scoped(
      { ...owner, role: 'LEGACY' as Actor['role'] },
      garment,
      false,
      jest.fn(),
    ),
  ).rejects.toThrow('Unauthorized');
  expect(statements).not.toHaveBeenCalled();
});

test('task detail and progress ignore another Employee’s identity even within the same company', async () => {
  const foreignTask = realEstate;
  for (const action of ['read', 'write']) {
    const { core, statements } = mockDatabase([
      ...membershipRows(garment, employeeId),
      [{ reschedulesAvailable: true }],
      ...(action === 'write' ? [[]] : []), // Scoped hierarchy lock.
      [],
    ]);
    jest.spyOn(core, 'actor').mockResolvedValue(employee);
    const tasks = new TaskService(core);
    const operation =
      action === 'read'
        ? tasks.list('mock', garment, { employeeIds: user }, foreignTask)
        : tasks.progress('mock', garment, foreignTask, {
            action: 'PROGRESS',
            note: 'Scoped update',
          });
    await expect(operation).rejects.toThrow('Task not found.');
    const [sql, params] = statements.mock.lastCall!;
    expect(sql).toContain('employee_id =');
    expect(params.slice(0, 3)).toEqual(
      action === 'read'
        ? [garment, employeeId, foreignTask]
        : [garment, foreignTask, employeeId],
    );
    expect(statements).toHaveBeenCalledTimes(action === 'read' ? 4 : 5);
    expect(
      statements.mock.calls.some(([query]) =>
        /\b(INSERT INTO|UPDATE public\.)/.test(query),
      ),
    ).toBe(false);
  }
});

test('fresh Owner sessions retain the login envelope and reject revoked credentials', async () => {
  const original = process.env.JWT_SECRET;
  process.env.JWT_SECRET =
    'synthetic-test-value-that-never-leaves-this-process';
  try {
    const core = new CoreService();
    const query = jest
      .fn<Promise<unknown[]>, [string, unknown[]]>()
      .mockResolvedValueOnce([
        { ...owner, password_hash: await hashPassword('synthetic-password') },
      ])
      .mockResolvedValueOnce([owner])
      .mockResolvedValueOnce([]);
    jest
      .spyOn(core, 'db')
      .mockResolvedValue({ query } as unknown as DataSource);
    const login = await core.login(owner.email, 'synthetic-password');
    expect(login.data).toMatchObject({
      id: owner.id,
      name: owner.display_name,
      roles: ['ADMIN'],
    });
    const token = 'Bearer ' + login.data.access_token;
    await expect(core.getSession(token)).resolves.toMatchObject({
      id: owner.id,
      roles: ['ADMIN'],
    });
    expect(query.mock.calls[1][1]).toEqual([
      owner.id,
      owner.auth_version,
      expect.stringMatching(/^[\w-]{43}$/),
    ]);
    await expect(core.getSession(token)).rejects.toThrow('Unauthorized');
  } finally {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  }
});

test('company creation uses the protected provisioning routine inside one scoped transaction', async () => {
  const { core, statements, transaction } = mockDatabase([
    [],
    [
      {
        id: realEstate,
        name: 'Real Estate',
        is_active: true,
        whatsapp_prefix: 'REAL ESTATE',
      },
    ],
    [{ name: 'Leasing' }],
  ]);
  const company = await new CompanyService(core).create(owner, {
    name: 'Real Estate',
    description: '',
    status: 'active',
    departments: ['Leasing'],
  });
  expect(company).toMatchObject({
    whatsappPrefix: 'REAL ESTATE',
    departments: ['Leasing'],
  });
  expect(transaction).toHaveBeenCalledTimes(1);
  expect(statements.mock.calls[0]).toEqual([
    expect.stringContaining("set_config('tms.user_id', $1, true)"),
    [owner.id],
  ]);
  expect(statements.mock.calls[1]).toEqual([
    expect.stringContaining('public.provision_company'),
    [
      owner.id,
      owner.auth_version,
      'Real Estate',
      null,
      ['Leasing'],
      true,
      'REAL ESTATE',
    ],
  ]);
  expect(statements.mock.calls[2]).toEqual([
    expect.stringContaining('FROM public.departments'),
    [realEstate],
  ]);
});

test('task creation rejects an assignee from a different company before any inserts', async () => {
  const { core, statements } = mockDatabase([
    ...membershipRows(garment, null),
    [],
  ]);
  jest.spyOn(core, 'actor').mockResolvedValue(owner);
  await expect(
    new TaskService(core).create('mock', garment, {
      title: 'Check stock',
      dueDate: '2026-11-20',
      assignedEmployeeIds: [user],
    }),
  ).rejects.toThrow('Choose active employees from this company.');
  expect(statements.mock.calls.some(([sql]) => /INSERT INTO/.test(sql))).toBe(
    false,
  );
});
