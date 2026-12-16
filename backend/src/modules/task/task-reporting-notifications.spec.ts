import { NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { CoreService } from '../core/core.service';
import {
  notifyReportingChange,
  TaskReportingNotifications,
} from './task-reporting-notifications';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const company = '00000000-0000-4000-8000-000000000001';
const task = '00000000-0000-4000-8000-000000000002';
const assignment = '00000000-0000-4000-8000-000000000003';
const before = '00000000-0000-4000-8000-000000000004';
const after = '00000000-0000-4000-8000-000000000005';
const user = '00000000-0000-4000-8000-000000000006';
const notice = '00000000-0000-4000-8000-000000000007';

function fixture(role = 'EMPLOYEE') {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>();
  const manager = { query } as unknown as EntityManager;
  const core = {
    actor: jest.fn().mockResolvedValue({ id: user, role }),
    membershipIds: jest.fn().mockResolvedValue([company]),
    db: jest.fn().mockResolvedValue({
      transaction: (run: (manager: EntityManager) => unknown) => run(manager),
    }),
    scoped: jest.fn((_actor, companyId, _owner, run) =>
      run(manager, { companyId }),
    ),
  };
  return {
    manager,
    query,
    inbox: new TaskReportingNotifications(core as unknown as CoreService),
  };
}

describe('reporting responsibility notifications', () => {
  it.each([
    [null, null],
    [before, before],
  ])('skips an unchanged collector', async (previous, next) => {
    const { manager, query } = fixture();
    await notifyReportingChange(
      manager,
      company,
      task,
      assignment,
      1,
      previous,
      next,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    [null, after],
    [before, after],
    [after, null],
  ])(
    'writes the removed and added recipients for the same assignment revision',
    async (previous, next) => {
      const { manager, query } = fixture();
      await notifyReportingChange(
        manager,
        company,
        task,
        assignment,
        4,
        previous,
        next,
      );
      expect(query).toHaveBeenCalledTimes(1);
      const [[sql, values]] = query.mock.calls;
      expect(values).toEqual([company, task, assignment, 4, previous, next]);
      expect(sql).toContain('change.kind, t.title, r.changed_at');
      expect(sql).toContain("($5::uuid, 'REMOVED'), ($6::uuid, 'ADDED')");
      expect(sql).toContain(
        "m.employee_id = change.employee_id AND m.role = 'EMPLOYEE'",
      );
      expect(sql).toContain(
        'ON CONFLICT (company_id, assignment_id, revision, recipient_user_id) DO NOTHING',
      );
    },
  );

  it('returns the latest change even after the recipient has marked every notice as read', async () => {
    const { inbox, query } = fixture();
    const data = { unread: 0, latestChangeId: notice, previews: [] };
    query
      .mockResolvedValueOnce([{ available: true }])
      .mockResolvedValueOnce([data]);
    await expect(inbox.list('session')).resolves.toEqual(data);
    const [, [sql, values]] = query.mock.calls;
    expect(values).toEqual([user, [company]]);
    expect(sql).toContain(
      'n.recipient_user_id = $1 AND n.company_id = ANY($2::uuid[])',
    );
    expect(sql).toContain('FROM visible WHERE read_at IS NULL');
    expect(sql).toContain(
      'SELECT id FROM visible ORDER BY "createdAt" DESC, id DESC LIMIT 1',
    );
  });

  it('keeps the inbox available before the migration', async () => {
    const { inbox, query } = fixture();
    query.mockResolvedValueOnce([{ available: false }]);
    await expect(inbox.list('session')).resolves.toEqual({
      unread: 0,
      latestChangeId: null,
      previews: [],
    });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('scopes mark-read to the recipient and company and hides a missing notice', async () => {
    const { inbox, query } = fixture();
    query
      .mockResolvedValueOnce([{ available: true }])
      .mockResolvedValueOnce([]);
    await expect(
      inbox.markRead('session', company, notice),
    ).rejects.toBeInstanceOf(NotFoundException);
    const [, [sql, values]] = query.mock.calls;
    expect(values).toEqual([company, user, notice]);
    expect(sql).toContain(
      'WHERE company_id = $1 AND recipient_user_id = $2 AND id = $3',
    );
  });

  it('does not expose employee messages to another role', async () => {
    const { inbox, query } = fixture('SUPERVISOR');
    await expect(inbox.list('session')).resolves.toEqual({
      unread: 0,
      latestChangeId: null,
      previews: [],
    });
    await expect(
      inbox.markRead('session', company, notice),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(query).not.toHaveBeenCalled();
  });
});
