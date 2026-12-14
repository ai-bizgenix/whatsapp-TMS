import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import { CoreService, type Actor } from '../core/core.service';
import { CompanyService } from './company.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const userId = 'd8a4f960-26d3-4aba-b374-d5304849e93a';
const companyId = 'b0b3a936-e60f-45a3-803a-9eec37d38bb9';
const owner: Actor = {
  id: userId,
  role: 'ADMIN',
  display_name: 'Owner',
  email: 'owner@tms.invalid',
  auth_version: 1,
};
const company = {
  id: companyId,
  name: 'Company',
  description: null,
  is_active: true,
};

function repository(rows: unknown[][]) {
  const core = new CoreService();
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]]>(
    async () => rows.shift() ?? [],
  );
  const transaction = jest.fn(
    async (fn: (manager: EntityManager) => Promise<unknown>) =>
      fn({ query } as unknown as EntityManager),
  );
  jest
    .spyOn(core, 'db')
    .mockResolvedValue({ transaction } as unknown as DataSource);
  return { query, service: new CompanyService(core) };
}

describe('CompanyService', () => {
  const scoped = [
    [{ company_id: companyId }],
    [{ companyId, companyName: 'Company', employeeId: null }],
  ];

  it('scopes the transaction and verifies active ownership before reading departments', async () => {
    const { service, query } = repository([
      ...scoped,
      [company],
      [{ name: 'Operations' }],
    ]);
    await expect(service.get(owner, companyId)).resolves.toEqual({
      id: companyId,
      name: 'Company',
      description: '',
      status: 'active',
      departments: ['Operations'],
    });
    expect(query.mock.calls[0]).toEqual([
      expect.stringContaining('m.user_id = $1 AND m.role = $2'),
      [userId, 'ADMIN', 1],
    ]);
    expect(query.mock.calls[1]).toEqual([
      expect.stringContaining('AND m.role = $4'),
      [companyId, userId, 1, 'ADMIN', true],
    ]);
    expect(query.mock.calls[3]).toEqual([
      expect.stringContaining('WHERE company_id = $1'),
      [companyId],
    ]);
  });

  it('returns no company data and performs no writes when membership lookup fails', async () => {
    const { service, query } = repository([[]]);
    await expect(
      service.update(owner, companyId, {
        name: 'New Name',
        description: '',
        departments: [],
        status: 'active',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('updates the selected company and preserves removed departments as inactive', async () => {
    const { service, query } = repository([
      ...scoped,
      [company],
      [],
      [],
      [],
      [{ name: 'Operations' }],
    ]);
    const updated = await service.update(owner, companyId, {
      name: ' New Name ',
      description: ' ',
      departments: [' Operations '],
      status: 'inactive',
    });
    expect(updated).toEqual({
      id: companyId,
      name: 'New Name',
      description: '',
      status: 'inactive',
      departments: ['Operations'],
    });
    expect(query.mock.calls[1][0]).toContain('FOR NO KEY UPDATE OF c');
    expect(query.mock.calls[3][1]).toEqual([
      companyId,
      'New Name',
      null,
      false,
    ]);
    expect(query.mock.calls[4]).toEqual([
      expect.stringContaining('SET is_active = false'),
      [companyId, ['Operations']],
    ]);
    expect(query.mock.calls[5]).toEqual([
      expect.stringContaining('ON CONFLICT'),
      [companyId, ['Operations']],
    ]);
  });

  it('rejects demo IDs and duplicate departments before querying', async () => {
    const { service, query } = repository([]);
    await expect(service.get(owner, 'demo-company')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(() =>
      service.update(owner, companyId, {
        name: 'Company',
        description: '',
        departments: ['Sales', ' sales '],
        status: 'active',
      }),
    ).toThrow(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });
});
