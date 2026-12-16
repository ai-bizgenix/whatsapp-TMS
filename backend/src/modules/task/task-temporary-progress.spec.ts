import type { EntityManager } from 'typeorm';
import { CoreService, type Actor, type WorkScope } from '../core/core.service';
import type { GoogleDriveService } from '../google-drive/google-drive.service';
import { TaskController } from './task.controller';
import { taskHistoryPage } from './task-history';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const uuid = (index: number) =>
  `feed0000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const supervisor: Actor = {
  id: uuid(1),
  role: 'SUPERVISOR',
  display_name: 'Lead',
  email: 'lead@example.test',
  auth_version: 1,
};
const [
  companyId,
  departmentId,
  ownerId,
  taskId,
  temporaryEmployeeId,
  assignmentId,
  requestKey,
] = [2, 3, 4, 5, 6, 7, 8].map(uuid);
const recordedAt = '2026-12-11T05:00:00.000Z';
const scope: WorkScope = {
  companyId,
  companyName: 'Fixture',
  employeeId: ownerId,
  supervisorDepartmentIds: [departmentId],
};

function fixture({
  actor = supervisor,
  owned = true,
  placement = departmentId,
  status = 'IN_PROGRESS',
  replay,
  reporting = false,
  frozen = false,
}: {
  actor?: Actor;
  owned?: boolean;
  placement?: string;
  status?: string;
  replay?: boolean;
  reporting?: boolean;
  frozen?: boolean;
} = {}) {
  const result = { id: taskId };
  const collector = { revision: 1 };
  const drive = {
    reservePhotoFileId: jest.fn().mockResolvedValue('fixture-photo'),
    uploadTaskPhoto: jest.fn().mockResolvedValue({
      fileId: 'fixture-photo',
      webViewLink: 'https://example.invalid/photo',
    }),
  };
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
    async (sql) => {
      if (sql.includes('FROM pg_catalog.pg_attribute'))
        return [
          {
            temporaryAvailable: true,
            reportingAvailable: reporting,
            reschedulesAvailable: frozen,
          },
        ];
      if (sql.startsWith('SELECT pg_advisory_xact_lock')) return [];
      if (sql.startsWith('WITH work_time AS'))
        return [{ recordedAt, submitted: false, outsideCompletionDay: false }];
      if (sql.startsWith('SELECT id, status, department_id FROM public.tasks'))
        return [{ id: taskId, department_id: placement }];
      if (sql.startsWith('SELECT a.status, a.temporary_employee_id'))
        return owned
          ? [
              {
                status,
                temporary_employee_id: temporaryEmployeeId,
                frozen:
                  frozen && sql.includes('hold_request.assignment_id = a.id'),
                recorded_at: recordedAt,
                ...(reporting
                  ? { revision: collector.revision, changed_at: recordedAt }
                  : {}),
              },
            ]
          : [];
      if (sql.startsWith('SELECT kind::text'))
        return replay === undefined ? [] : [{ matches: replay }];
      if (sql.startsWith('SELECT drive_file_id, submission_sha256')) return [];
      if (sql.startsWith('WITH changed AS')) return [{ id: assignmentId }];
      if (
        sql.startsWith('INSERT INTO public.task_progress_photo_uploads') ||
        sql.startsWith('DELETE FROM public.task_progress_photo_uploads') ||
        sql.startsWith('INSERT INTO public.task_progress_updates') ||
        sql.startsWith('WITH state AS')
      )
        return [];
      if (sql.includes('ORDER BY t.created_at')) return [result];
      throw new Error(`Unexpected query: ${sql}`);
    },
  );
  const core = new CoreService();
  jest.spyOn(core, 'actor').mockResolvedValue(actor);
  const scoped = jest
    .spyOn(core, 'scoped')
    .mockImplementation(async (_actor, _company, _admin, run) =>
      run(
        { query } as unknown as EntityManager,
        actor.role === 'EMPLOYEE'
          ? { ...scope, supervisorDepartmentIds: undefined }
          : scope,
      ),
    );
  const controller = new TaskController(
    new TaskService(
      core,
      undefined,
      undefined,
      drive as unknown as GoogleDriveService,
    ),
  );
  const submit = (
    body: Parameters<TaskController['temporaryProgress']>[4],
    photo?: Parameters<TaskController['temporaryProgress']>[5],
  ) =>
    controller.temporaryProgress(
      'session',
      companyId,
      taskId,
      assignmentId,
      body,
      photo,
    );
  return { query, result, scoped, submit, collector, drive };
}

describe('temporary assignment progress', () => {
  const delegate: Actor = { ...supervisor, id: uuid(19), role: 'EMPLOYEE' };
  it.each([supervisor, delegate])(
    'blocks new temporary progress from a current $role collector while frozen',
    async (actor) => {
      const { submit, query } = fixture({
        actor,
        reporting: true,
        frozen: true,
      });
      await expect(
        submit({ action: 'PROGRESS', note: 'Update', requestKey }),
      ).rejects.toThrow('frozen');
      expect(
        query.mock.calls.some(([sql]) =>
          sql.startsWith('INSERT INTO public.task_progress_updates'),
        ),
      ).toBe(false);
    },
  );
  it('records the current collector and temporary worker independently after a previous Done', async () => {
    const { query, submit } = fixture({
      actor: delegate,
      reporting: true,
      status: 'COMPLETED',
    });
    await submit({ action: 'PROGRESS', note: 'Checked progress', requestKey });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('r.collector_employee_id = $5'),
      expect.arrayContaining([assignmentId, delegate.id, ownerId]),
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('FROM public.temporary_employees e'),
      expect.arrayContaining([
        assignmentId,
        delegate.id,
        temporaryEmployeeId,
        'Checked progress',
      ]),
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE public.task_assignments'),
      [companyId, assignmentId, 'IN_PROGRESS', recordedAt, 'COMPLETED'],
    );
  });

  it('rejects a photo when collection passes away and back during the upload', async () => {
    const { query, submit, collector, drive } = fixture({
      actor: delegate,
      reporting: true,
    });
    drive.uploadTaskPhoto.mockImplementationOnce(async () => {
      collector.revision += 2;
      return {
        fileId: 'fixture-photo',
        webViewLink: 'https://example.invalid/photo',
      };
    });
    await expect(
      submit(
        { action: 'COMPLETED', note: 'Checked the work', requestKey },
        {
          buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
          mimetype: 'image/jpeg',
        },
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(drive.uploadTaskPhoto).toHaveBeenCalledTimes(1);
    expect(
      query.mock.calls.some(([sql]) =>
        sql.startsWith('INSERT INTO public.task_progress_updates'),
      ),
    ).toBe(false);
  });

  it('writes an evidence row under the authenticated Supervisor and rolls up existing task status', async () => {
    const { query, result, submit } = fixture();
    await expect(
      submit({
        action: 'COMPLETED',
        note: '  Confirmed by consultant.  ',
        requestKey,
      }),
    ).resolves.toEqual(result);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE OF a'),
      [companyId, taskId, assignmentId, supervisor.id],
    );
    const authorizationSql = query.mock.calls.find(([sql]) =>
      sql.includes('FOR UPDATE OF a'),
    )[0];
    expect(authorizationSql).toContain(
      "a.assignment_type = 'TEMPORARY' AND a.unassigned_at IS NULL",
    );
    expect(authorizationSql).toContain(
      'HAVING count(DISTINCT candidate.user_id) = 1',
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('FROM public.temporary_employees e'),
      [
        companyId,
        assignmentId,
        'COMPLETED',
        supervisor.id,
        'Confirmed by consultant.',
        null,
        temporaryEmployeeId,
        departmentId,
        null,
        requestKey,
        null,
        null,
        null,
        null,
        null,
        recordedAt,
      ],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE public.task_assignments'),
      [companyId, assignmentId, 'COMPLETED', recordedAt, 'IN_PROGRESS'],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE public.tasks'),
      [companyId, taskId, false],
    );
    expect(
      query.mock.calls.every(([sql]) => !/whatsapp|daily_submission/.test(sql)),
    ).toBe(true);
  });

  it('rejects an Admin before opening the scoped transaction', async () => {
    const { query, scoped, submit } = fixture({
      actor: { ...supervisor, role: 'ADMIN' },
    });
    await expect(
      submit({ action: 'PROGRESS', note: 'Update' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(scoped).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('denies employee progress when the reporting migration is unavailable', async () => {
    const { query, submit } = fixture({
      actor: { ...supervisor, role: 'EMPLOYEE' },
    });
    await expect(
      submit({ action: 'PROGRESS', note: 'Update' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([{ owned: false }, { placement: uuid(20) }])(
    'rejects out-of-scope progress for %j',
    async (options) => {
      const { query, submit } = fixture(options);
      await expect(
        submit({ action: 'PROGRESS', note: 'Update' }),
      ).rejects.toMatchObject({ status: 404 });
      expect(query.mock.calls.every(([sql]) => !sql.startsWith('INSERT'))).toBe(
        true,
      );
    },
  );

  it.each(['PROGRESS', 'COMPLETED', 'INCOMPLETE'] as const)(
    'requires a temporary progress note for %s',
    async (action) => {
      const { scoped, submit } = fixture();
      await expect(
        submit({
          action,
          note: '   ',
          ...(action === 'INCOMPLETE'
            ? { incompleteReason: 'Pending review' }
            : {}),
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(scoped).not.toHaveBeenCalled();
    },
  );

  it('never reopens a completed temporary assignment, and replays completion only when the recorded details match', async () => {
    const done = { action: 'COMPLETED', note: 'Done' };
    const { result, submit, query } = fixture({
      status: 'COMPLETED',
      replay: true,
    });
    await expect(submit(done)).resolves.toEqual(result);
    await expect(
      submit({ action: 'PROGRESS', note: 'Reopen' }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      fixture({ status: 'COMPLETED', replay: false }).submit(done),
    ).rejects.toMatchObject({ status: 409 });
    expect(query.mock.calls.every(([sql]) => !sql.startsWith('INSERT'))).toBe(
      true,
    );
  });

  it('reads temporary history using owner and department authorization with derived status transitions', async () => {
    const query = jest.fn().mockResolvedValue([{ items: [] }]);
    await taskHistoryPage(
      { query } as unknown as EntityManager,
      scope,
      taskId,
      'progress',
      {},
      true,
    );
    const [[sql, parameters]] = query.mock.calls;
    expect(sql).toContain('owner.employee_id = $3');
    expect(sql).toContain('p.department_id = ANY($4::uuid[])');
    expect(sql).toContain('p.recorded_by_user_id END AS "actorId"');
    expect(sql).toContain('THEN \'IN_PROGRESS\' END AS "previousStatus"');
    expect(sql).toContain(
      "CASE WHEN p.kind = 'COMPLETED' THEN 'COMPLETED' ELSE 'IN_PROGRESS' END",
    );
    expect(parameters).toEqual([
      companyId,
      taskId,
      ownerId,
      [departmentId],
      25,
      1,
    ]);
  });
});
