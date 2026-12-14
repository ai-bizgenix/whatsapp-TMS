import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import { CoreService, type Actor } from '../core/core.service';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('WhatsApp dashboard authorization', () => {
  const original = process.env;
  const user = '00000000-0000-4000-8000-000000000001';
  const first = '00000000-0000-4000-8000-000000000002';
  const second = '00000000-0000-4000-8000-000000000003';
  const outsider = '00000000-0000-4000-8000-000000000004';
  const employee = '00000000-0000-4000-8000-000000000005';
  const phone = '+919000000001';
  let actor: Actor;
  let active: boolean;
  let companyActive: boolean;
  let employeeActive: boolean;
  let memberships: string[];
  let registeredPhone: string;
  let query: jest.Mock;
  let service: WhatsAppDashboardAccessService;

  beforeEach(() => {
    process.env = { ...original, WHATSAPP_TEAM_USER_IDS: user };
    actor = {
      id: user,
      role: 'ADMIN',
      display_name: 'Sender',
      email: 'fixture@example.test',
      auth_version: 1,
    };
    active = companyActive = employeeActive = true;
    registeredPhone = phone;
    memberships = [first, second];
    query = jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('SELECT id, role, display_name')) {
        const candidate =
          actor.role === 'ADMIN'
            ? registeredPhone === params[0]
            : (params[1] as string[]).includes(actor.id);
        return active && candidate ? [actor] : [];
      }
      if (sql.includes('SELECT m.company_id'))
        return memberships.map((company_id) => ({ company_id }));
      if (sql.includes('FROM public.supervisor_departments'))
        return [{ department_id: first }];
      if (sql.includes('u.whatsapp_number = $5')) {
        expect(sql).toContain('c.id = $1 AND c.is_active AND m.user_id = $2');
        const company = params[0] as string;
        return active &&
          companyActive &&
          memberships.includes(company) &&
          registeredPhone === params[4] &&
          (actor.role === 'ADMIN' || employeeActive)
          ? [
              {
                companyId: company,
                companyName: company,
                employeeId: actor.role === 'ADMIN' ? null : employee,
              },
            ]
          : [];
      }
      if (sql.includes('u.is_shared_team_account')) {
        expect(sql).toContain('c.id = $1');
        const company = params[0] as string;
        return active &&
          companyActive &&
          memberships.includes(company) &&
          (actor.role === 'ADMIN' || employeeActive)
          ? [
              {
                companyId: company,
                companyName: company,
                employeeId: actor.role === 'ADMIN' ? null : employee,
              },
            ]
          : [];
      }
      throw new Error('Unexpected authorization query');
    });
    const core = new CoreService();
    const database = {
      transaction: async (read: (manager: EntityManager) => Promise<unknown>) =>
        read({ query } as unknown as EntityManager),
    } as DataSource;
    jest.spyOn(core, 'db').mockResolvedValue(database);
    service = new WhatsAppDashboardAccessService(core);
  });

  afterEach(() => {
    process.env = original;
    jest.restoreAllMocks();
  });

  it('discovers every authorized Admin company without selecting one', async () => {
    const result = await service.resolve(phone);
    expect(result.memberships.map((m) => m.companyId)).toEqual([first, second]);
    const companies = await service.allCompanies(
      phone,
      async (_manager, scope) => scope.companyId,
    );
    expect(companies).toEqual([first, second]);
  });

  it('rejects an unauthorized company before calling the read operation', async () => {
    const read = jest.fn();
    await expect(service.scoped(phone, outsider, read)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['ADMIN', 'SUPERVISOR', 'EMPLOYEE'] as const)(
    'authorizes a registered unverified %s through actual CoreService scoping',
    async (role) => {
      actor.role = role;
      await service.scoped(phone, second, async (_manager, scope, resolved) => {
        expect(scope.companyId).toBe(second);
        expect(resolved.role).toBe(role);
        expect(scope.employeeId).toBe(role === 'ADMIN' ? null : employee);
        if (role === 'SUPERVISOR')
          expect(scope.supervisorDepartmentIds).toEqual([first]);
      });
      const sql = query.mock.calls.map(([statement]) => statement).join('\n');
      expect(sql).not.toContain('whatsapp_verified_at');
      expect(sql).not.toMatch(
        /row_security\s*=\s*off|DISABLE ROW LEVEL SECURITY/i,
      );
      expect(sql).toContain('m.is_active');
      expect(sql).toContain('u.is_active');
      expect(sql).toContain('u.auth_version');
    },
  );

  it.each([
    'number',
    'inactive user',
    'inactive company',
    'inactive membership',
    'inactive employee',
    'team allowlist',
  ])('fails closed for %s', async (reason) => {
    actor.role = 'EMPLOYEE';
    if (reason === 'number') registeredPhone = '+919000000009';
    if (reason === 'inactive user') active = false;
    if (reason === 'inactive company') companyActive = false;
    if (reason === 'inactive membership') memberships = [];
    if (reason === 'inactive employee') employeeActive = false;
    if (reason === 'team allowlist') process.env.WHATSAPP_TEAM_USER_IDS = '';
    await expect(service.resolve(phone)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('rechecks phone binding after discovery, before reading any tasks', async () => {
    const resolve = service.resolve.bind(service);
    jest.spyOn(service, 'resolve').mockImplementation(async (number) => {
      const result = await resolve(number);
      registeredPhone = '+919000000009';
      return result;
    });
    const read = jest.fn();
    await expect(service.scoped(phone, first, read)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects two distinct active identities sharing a sender number', async () => {
    const execute = query.getMockImplementation();
    query.mockImplementation((sql, params) =>
      sql.includes('SELECT id, role, display_name')
        ? [{ ...actor }, { ...actor, id: outsider }]
        : execute(sql, params),
    );
    await expect(service.resolve(phone)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects malformed numbers and company IDs', async () => {
    await expect(service.resolve('919000000001')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.scoped(phone, 'all', jest.fn()),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
