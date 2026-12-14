import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import { CoreService, type Actor } from '../core/core.service';
import type { TaskService } from '../task/task.service';
import { TemporaryEmployeesService } from './temporary-employees.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const companyId = 'b0b3a936-e60f-45a3-803a-9eec37d38bb9';
const otherCompany = 'e21765f2-08ad-487b-84ec-cdac73e23aff';
const departmentId = '9dbb2de5-f545-405d-9e6b-e100c95bbc7b';
const otherDepartment = '132eb40f-a9ee-427d-b28d-8fe6efdd1527';
const admin: Actor = {
  id: 'd8a4f960-26d3-4aba-b374-d5304849e93a',
  role: 'ADMIN',
  display_name: 'Admin',
  email: 'admin@tms.invalid',
  auth_version: 1,
};
const supervisor: Actor = {
  ...admin,
  id: 'f75a902e-7a14-441d-9827-dd13e0049d73',
  role: 'SUPERVISOR',
};
const secondSupervisor: Actor = {
  ...supervisor,
  id: '3b4db484-49aa-4c12-9e65-2300d40ded1b',
};
const supervisorEmployeeId = 'c709c256-323a-4fdc-8f79-32da09bc4548';
const active = {
  id: 'f22eae6c-a638-4259-83b0-2beed95bf769',
  name: 'Anil Singh',
  companyId,
  departmentId,
  createdByUserId: supervisor.id,
  isActive: true,
  archivedAt: null,
  archivedByUserId: null,
};
const archived = {
  ...active,
  isActive: false,
  archivedAt: new Date('2026-12-01T00:00:00.000Z'),
  archivedByUserId: supervisor.id,
};
const availableDepartment = [{ id: departmentId }];

function scopeRows(actor: Actor, departments = [departmentId]) {
  const rows: unknown[][] = [
    [{ company_id: companyId }],
    [
      {
        companyId,
        companyName: 'Company',
        employeeId: actor.role === 'ADMIN' ? null : supervisorEmployeeId,
      },
    ],
  ];
  if (actor.role === 'SUPERVISOR') {
    rows.push(departments.map((department_id) => ({ department_id })));
  }
  return rows;
}

function repository(actor: Actor, rows: unknown[][]) {
  const core = new CoreService();
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]]>(
    async () => rows.shift() ?? [],
  );
  const manager = { query } as unknown as EntityManager;
  const transaction = jest.fn(
    async (fn: (manager: EntityManager) => Promise<unknown>) => fn(manager),
  );
  jest.spyOn(core, 'actor').mockResolvedValue(actor);
  jest
    .spyOn(core, 'db')
    .mockResolvedValue({ transaction } as unknown as DataSource);
  const readTemporaryEmployeeTasks = jest.fn().mockResolvedValue([]);
  const service = new TemporaryEmployeesService(core, {
    readTemporaryEmployeeTasks,
  } as unknown as TaskService);
  return { service, query, manager, readTemporaryEmployeeTasks };
}

describe('TemporaryEmployeesService', () => {
  it('lets an Admin create in a selected department in an authorized company and trims the name', async () => {
    const created = { ...active, createdByUserId: admin.id };
    const { service, query } = repository(admin, [
      ...scopeRows(admin),
      availableDepartment,
      [created],
    ]);
    await expect(
      service.create('session', undefined, {
        name: '  Anil Singh  ',
        companyId,
        departmentId,
      }),
    ).resolves.toEqual(created);
    expect(query.mock.calls[2]).toEqual([
      expect.stringContaining(
        'WHERE company_id = $1 AND id = $2 AND is_active',
      ),
      [companyId, departmentId],
    ]);
    expect(query.mock.calls[3]).toEqual([
      expect.stringContaining('INSERT INTO public.temporary_employees'),
      [companyId, departmentId, 'Anil Singh', admin.id],
    ]);
  });

  it('requires Admin department selection and rejects a department outside the company', async () => {
    const { service, query } = repository(admin, [
      ...scopeRows(admin),
      ...scopeRows(admin),
      [],
    ]);
    await expect(
      service.create('session', companyId, { name: active.name }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create('session', companyId, {
        name: active.name,
        departmentId: otherDepartment,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(query.mock.calls[4][1]).toEqual([companyId, otherDepartment]);
    expect(query).toHaveBeenCalledTimes(5);
  });

  it('derives a Supervisor department from their authenticated scope', async () => {
    const { service, query } = repository(supervisor, [
      ...scopeRows(supervisor),
      availableDepartment,
      [active],
    ]);
    await expect(
      service.create('session', companyId, { name: active.name }),
    ).resolves.toEqual(active);
    expect(query.mock.calls[2]).toEqual([
      expect.stringContaining('sd.supervisor_user_id = $2 AND d.is_active'),
      [companyId, supervisor.id],
    ]);
    expect(query.mock.calls[4][1]).toEqual([
      companyId,
      departmentId,
      active.name,
      supervisor.id,
    ]);
  });

  it('rejects a Supervisor department outside their scope before a write', async () => {
    const { service, query } = repository(supervisor, scopeRows(supervisor));
    await expect(
      service.create('session', companyId, {
        name: active.name,
        departmentId: otherDepartment,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('requires Supervisors with multiple authorized departments to select one of them', async () => {
    const departments = [departmentId, otherDepartment];
    const { service } = repository(supervisor, [
      ...scopeRows(supervisor, departments),
      ...scopeRows(supervisor, departments),
      availableDepartment,
      [active],
    ]);
    await expect(
      service.create('session', companyId, { name: active.name }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create('session', companyId, { name: active.name, departmentId }),
    ).resolves.toEqual(active);
  });

  it('shares the active directory between Supervisors in the same department', async () => {
    for (const actor of [supervisor, secondSupervisor]) {
      const { service, query } = repository(actor, [
        ...scopeRows(actor),
        [active],
      ]);
      await expect(service.list('session', companyId, {})).resolves.toEqual([
        active,
      ]);
      expect(query.mock.calls[3]).toEqual([
        expect.stringContaining('department_id = ANY($2)'),
        [companyId, [departmentId], true, null],
      ]);
      expect(query.mock.calls[3][0]).not.toContain('created_by_user_id =');
    }
  });

  it('hides a temporary employee from a Supervisor in a different department', async () => {
    const { service, query, readTemporaryEmployeeTasks } = repository(
      supervisor,
      [...scopeRows(supervisor, [otherDepartment]), []],
    );
    await expect(
      service.taskHistory('session', companyId, active.id, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(query.mock.calls[3]).toEqual([
      expect.stringContaining('department_id = ANY($2)'),
      [companyId, [otherDepartment], active.id],
    ]);
    expect(readTemporaryEmployeeTasks).not.toHaveBeenCalled();
  });

  it('rejects cross-company access and conflicting body and header companies', async () => {
    const { service, query } = repository(supervisor, [
      [{ company_id: companyId }],
    ]);
    await expect(
      service.get('session', otherCompany, active.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.create('session', companyId, {
        name: active.name,
        companyId: otherCompany,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('allows duplicate names as separate records', async () => {
    const duplicate = { ...active, id: otherDepartment };
    const { service, query } = repository(supervisor, [
      ...scopeRows(supervisor),
      availableDepartment,
      [active],
      ...scopeRows(supervisor),
      availableDepartment,
      [duplicate],
    ]);
    const draft = { name: active.name };
    await expect(service.create('session', companyId, draft)).resolves.toEqual(
      active,
    );
    await expect(service.create('session', companyId, draft)).resolves.toEqual(
      duplicate,
    );
    expect(query.mock.calls[9]).toEqual(query.mock.calls[4]);
  });

  it.each(['', ' \n\t ', 'Anil\u0000Singh', undefined])(
    'rejects an invalid name %p before querying company data',
    async (name) => {
      const { service, query } = repository(supervisor, []);
      await expect(
        service.create('session', companyId, { name }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('lets authorized callers request archived records and rejects invalid statuses', async () => {
    const { service, query } = repository(admin, [
      ...scopeRows(admin),
      [archived],
      ...scopeRows(admin),
    ]);
    await expect(
      service.list('session', companyId, { status: 'archived' }),
    ).resolves.toEqual([archived]);
    expect(query.mock.calls[2][1]).toEqual([companyId, null, false, null]);
    await expect(
      service.list('session', companyId, { status: 'invalid' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows a scoped name edit and rejects department reassignment', async () => {
    const renamed = { ...active, name: 'A. Singh' };
    const { service, query } = repository(secondSupervisor, [
      ...scopeRows(secondSupervisor),
      [renamed],
      ...scopeRows(secondSupervisor),
    ]);
    await expect(
      service.update('session', companyId, active.id, { name: ' A. Singh ' }),
    ).resolves.toEqual(renamed);
    expect(query.mock.calls[3][1]).toEqual([
      companyId,
      [departmentId],
      active.id,
      'A. Singh',
    ]);
    await expect(
      service.update('session', companyId, active.id, {
        name: renamed.name,
        departmentId: otherDepartment,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(query).toHaveBeenCalledTimes(7);
  });

  it('locks the employee when archiving or restoring and retries without rewriting archive metadata', async () => {
    const { service, query } = repository(supervisor, [
      ...scopeRows(supervisor),
      [active],
      [archived],
      ...scopeRows(supervisor),
      [archived],
      ...scopeRows(supervisor),
      [archived],
      [active],
    ]);
    await expect(
      service.setActive('session', companyId, active.id, false),
    ).resolves.toEqual(archived);
    await expect(
      service.setActive('session', companyId, active.id, false),
    ).resolves.toEqual(archived);
    await expect(
      service.setActive('session', companyId, active.id, true),
    ).resolves.toEqual(active);
    expect(query.mock.calls[3][0]).toContain('FOR UPDATE');
    expect(query.mock.calls[4][1]).toEqual([
      companyId,
      [departmentId],
      active.id,
      false,
      supervisor.id,
    ]);
    expect(query.mock.calls[12][0]).toContain('FOR UPDATE');
    expect(query.mock.calls[13][1]).toEqual([
      companyId,
      [departmentId],
      active.id,
      true,
      supervisor.id,
    ]);
    expect(query).toHaveBeenCalledTimes(14);
  });

  it('reuses task visibility for authorized history, including archived records', async () => {
    const { service, manager, readTemporaryEmployeeTasks } = repository(admin, [
      ...scopeRows(admin),
      [archived],
    ]);
    const page = { page: '2' };
    await expect(
      service.taskHistory('session', companyId, active.id, page),
    ).resolves.toEqual([]);
    expect(readTemporaryEmployeeTasks).toHaveBeenCalledWith(
      manager,
      { companyId, companyName: 'Company', employeeId: null },
      active.id,
      page,
    );
  });

  it('rejects callers with the regular Employee role before accessing the directory', async () => {
    const { service, query } = repository(
      { ...supervisor, role: 'EMPLOYEE' },
      [],
    );
    await expect(service.list('session', companyId, {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(query).not.toHaveBeenCalled();
  });
});
