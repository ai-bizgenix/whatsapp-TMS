import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { type Actor, CoreService, type WorkScope } from '../core/core.service';
import type { GoogleDriveService } from '../google-drive/google-drive.service';
import { maxCompletionPhotoBytes } from './completion-photo';
import { TaskService } from './task.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const companyId = '00000000-0000-4000-8000-000000000001';
const taskId = '00000000-0000-4000-8000-000000000002';
const employeeId = '00000000-0000-4000-8000-000000000003';
const assignmentId = '00000000-0000-4000-8000-000000000004';
const otherId = '00000000-0000-4000-8000-000000000005';
const requestKey = '00000000-0000-4000-8000-000000000006';
const departmentId = '00000000-0000-4000-8000-000000000007';
const actor: Actor = {
  id: '00000000-0000-4000-8000-000000000008',
  role: 'EMPLOYEE',
  display_name: 'Fixture Employee',
  email: 'employee@example.test',
  auth_version: 1,
};
const scope: WorkScope = { companyId, employeeId, companyName: 'Fixture' };
const upload = {
  buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  mimetype: 'image/jpeg',
};
const sha256 = createHash('sha256').update(upload.buffer).digest('hex');
const savedPhoto = {
  fileId: 'drive-file-id',
  webViewLink: 'https://drive.google.com/file/d/drive-file-id/view?usp=sharing',
};
const working = { action: 'PROGRESS', note: 'Working with proof', requestKey };
const recordedAt = '2026-12-10 18:29:59.999999+00';
const localDate = '2026-12-10';
const olderCompletion = '2026-12-09 18:29:59.999999+00';
const sameDayCompletion = '2026-12-09 18:30:00+00';
const readsAssignment = (sql: string) =>
  sql.startsWith('SELECT status') &&
  sql.includes('FROM public.task_assignments');

type Reservation = {
  operationKey: unknown;
  clientKey: unknown;
  submission_sha256: unknown;
  drive_file_id: unknown;
};

function fixture() {
  let depth = 0;
  let reservations: Reservation[] = [];
  let progress: unknown[][] = [];
  const target: {
    companyAllowed: boolean;
    assignment: string | null;
    status: 'IN_PROGRESS' | 'COMPLETED';
    taskStatus: 'IN_PROGRESS' | 'COMPLETED';
    completedAt: string | null;
    visible: boolean;
    failCommit: boolean;
    submitted: boolean;
    frozen: boolean;
  } = {
    companyAllowed: true,
    assignment: assignmentId,
    status: 'IN_PROGRESS',
    taskStatus: 'IN_PROGRESS',
    completedAt: null,
    visible: true,
    failCommit: false,
    submitted: false,
    frozen: false,
  };

  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
    async (sql, params = []) => {
      expect(depth).toBe(1);
      if (sql.startsWith('SELECT id FROM public.task_assignments')) {
        return target.assignment &&
          params[0] === companyId &&
          params[1] === taskId &&
          params[2] === employeeId
          ? [{ id: target.assignment }]
          : [];
      }
      if (readsAssignment(sql)) {
        expect(params).toEqual([
          companyId,
          target.assignment,
          taskId,
          employeeId,
        ]);
        return [
          {
            status: target.status,
            completedAt: target.completedAt,
            frozen:
              sql.includes(
                'hold_request.assignment_id = task_assignments.id',
              ) && target.frozen,
          },
        ];
      }
      if (sql.startsWith('SELECT id, status, department_id FROM public.tasks'))
        return [
          {
            id: taskId,
            status: target.taskStatus,
            department_id: departmentId,
          },
        ];
      if (sql.startsWith('SELECT id FROM public.employees'))
        return [{ id: employeeId }];
      if (sql.includes('FROM pg_catalog.pg_attribute'))
        return [{ available: false, reschedulesAvailable: true }];
      if (sql.includes('ORDER BY t.created_at DESC, t.id'))
        return target.visible ? [{ id: taskId, status: target.status }] : [];
      if (sql.startsWith('SELECT pg_advisory_xact_lock')) return [];
      if (sql.startsWith('WITH work_time AS')) {
        const completion =
          target.status === 'COMPLETED' ? target.completedAt : null;
        expect(params).toEqual([companyId, employeeId, completion]);
        return [
          {
            recordedAt,
            submitted: target.submitted,
            outsideCompletionDay: completion === olderCompletion,
          },
        ];
      }
      if (sql.startsWith('WITH observed AS')) {
        expect(params).toEqual([companyId, null, employeeId, actor.id]);
        expect(sql).toContain('SELECT DISTINCT a.task_id');
        expect(sql).toContain('FROM eligible e WHERE EXISTS (');
        expect(sql).toContain('SELECT DISTINCT ON (a.task_id)');
        expect(sql).toContain(
          'ORDER BY a.task_id, p.recorded_at DESC, p.id DESC',
        );
        const latest = progress.at(-1);
        return [
          {
            localDate,
            currentDate: localDate,
            nextRolloverAt: new Date('2026-12-10T18:30:00Z'),
            eligibleTaskIds: [taskId],
            updatedTaskCount: latest ? 1 : 0,
            receipt: null,
            latestUpdates: latest
              ? [{ taskId, note: latest[4], status: latest[2] }]
              : [],
          },
        ];
      }

      if (sql.startsWith('SELECT kind::text')) {
        const [
          ,
          ,
          requestedKey,
          action,
          note,
          amount,
          reason,
          mime,
          allowCompletionReplay,
        ] = params;
        const found =
          progress.find((row) => requestedKey && row[9] === requestedKey) ??
          (allowCompletionReplay
            ? progress.find((row) => row[2] === 'COMPLETED')
            : undefined);
        return found
          ? [
              {
                matches:
                  found[2] === action &&
                  found[4] === note &&
                  found[5] === amount &&
                  found[8] === reason &&
                  found[10] === mime,
                bytes: null,
                size: found[13],
                sha256: found[14],
              },
            ]
          : [];
      }
      if (sql.startsWith('SELECT drive_file_id, submission_sha256')) {
        const [, , operationKey, clientKey] = params;
        const existing =
          reservations.find(
            (row) => clientKey && clientKey === row.clientKey,
          ) ?? reservations.find((row) => operationKey === row.operationKey);
        return existing ? [existing] : [];
      }
      if (sql.startsWith('INSERT INTO public.task_progress_photo_uploads')) {
        const [, , operationKey, clientKey, submission_sha256, drive_file_id] =
          params;
        reservations.push({
          operationKey,
          clientKey,
          submission_sha256,
          drive_file_id,
        });
        return [];
      }
      if (sql.startsWith('DELETE FROM public.task_progress_photo_uploads')) {
        reservations = reservations.filter(
          (row) => row.drive_file_id !== params[2],
        );
        return [];
      }
      if (sql.startsWith('INSERT INTO public.task_progress_updates')) {
        progress.push(params);
        return [];
      }
      if (sql.startsWith('WITH changed AS (UPDATE public.task_assignments')) {
        const [, , nextStatus, completedAt] = params as [
          string,
          string,
          typeof target.status,
          string | null,
        ];
        expect(params).toEqual([
          companyId,
          target.assignment,
          nextStatus,
          completedAt,
          target.status,
        ]);
        expect(sql).toContain('ELSE NULL END');
        target.status = nextStatus;
        target.completedAt =
          nextStatus === 'COMPLETED' ? (completedAt ?? recordedAt) : null;
        return [{ id: target.assignment }];
      }
      if (sql.startsWith('WITH state AS')) {
        expect(params.slice(0, 2)).toEqual([companyId, taskId]);
        target.taskStatus = target.status;
        return [];
      }
      if (
        sql.startsWith('SELECT quantity_done FROM public.task_progress_updates')
      )
        return [];
      throw new Error(`Unexpected task query: ${sql.split('\n')[0]}`);
    },
  );

  const manager = { query } as unknown as EntityManager;
  const core = new CoreService();
  const authenticated = jest.spyOn(core, 'actor').mockResolvedValue(actor);
  jest
    .spyOn(core, 'scoped')
    .mockImplementation(async (currentActor, company, _owner, operation) => {
      if (company !== companyId || !target.companyAllowed)
        throw new ForbiddenException();
      const previous = {
        progress: [...progress],
        reservations: [...reservations],
        status: target.status,
        taskStatus: target.taskStatus,
        completedAt: target.completedAt,
      };
      depth += 1;
      try {
        const result = await operation(
          manager,
          currentActor.role === 'SUPERVISOR'
            ? { ...scope, supervisorDepartmentIds: [departmentId] }
            : scope,
        );
        if (target.failCommit && previous.progress.length !== progress.length) {
          target.failCommit = false;
          throw new Error('Fixture database commit failed');
        }
        return result;
      } catch (error) {
        progress = previous.progress;
        reservations = previous.reservations;
        target.status = previous.status;
        target.taskStatus = previous.taskStatus;
        target.completedAt = previous.completedAt;
        throw error;
      } finally {
        depth -= 1;
      }
    });

  const drive = {
    reservePhotoFileId: jest.fn(async () => {
      expect(depth).toBe(0);
      expect(query.mock.calls.some(([sql]) => readsAssignment(sql))).toBe(true);
      return savedPhoto.fileId;
    }),
    uploadTaskPhoto: jest.fn<
      Promise<typeof savedPhoto>,
      [string, { bytes: Buffer; mime: string; sha256: string }]
    >(async (fileId) => {
      expect(depth).toBe(0);
      expect(reservations).toContainEqual(
        expect.objectContaining({ drive_file_id: fileId }),
      );
      return {
        fileId,
        webViewLink: savedPhoto.webViewLink.replace(savedPhoto.fileId, fileId),
      };
    }),
  };
  const service = new TaskService(
    core,
    undefined,
    undefined,
    drive as unknown as GoogleDriveService,
  );
  return {
    service,
    drive,
    authenticated,
    target,
    query,
    snapshot: () => ({ progress, reservations }),
  };
}

describe('task progress Drive photos', () => {
  it('rechecks the exact assignment after upload and preserves a previous update when frozen', async () => {
    const { service, drive, target, snapshot } = fixture();
    await service.progress('auth', companyId, taskId, {
      ...working,
      requestKey: otherId,
    });
    drive.uploadTaskPhoto.mockImplementationOnce(async () => {
      target.frozen = true;
      return savedPhoto;
    });
    await expect(
      service.progress('auth', companyId, taskId, working, upload),
    ).rejects.toThrow('frozen');
    await expect(
      service.progress('auth', companyId, taskId, working),
    ).rejects.toThrow('frozen');
    expect(snapshot().progress).toHaveLength(1);
  });
  it.each([
    ['COMPLETED', 'COMPLETED'],
    ['PROGRESS', 'IN_PROGRESS'],
  ])(
    'persists photo metadata for %s after Drive calls outside the scope transaction',
    async (action, status) => {
      const { service, drive, authenticated, snapshot, query } = fixture();
      await expect(
        service.progress(
          'auth',
          companyId,
          taskId,
          { ...working, action },
          upload,
        ),
      ).resolves.toEqual({ id: taskId, status });
      expect(drive.uploadTaskPhoto).toHaveBeenCalledWith(savedPhoto.fileId, {
        bytes: upload.buffer,
        mime: upload.mimetype,
        sha256,
      });
      expect(authenticated).toHaveBeenCalledTimes(3);
      expect(snapshot().progress[0].slice(10)).toEqual([
        upload.mimetype,
        savedPhoto.fileId,
        savedPhoto.webViewLink,
        upload.buffer.length,
        sha256,
        recordedAt,
      ]);
      expect(snapshot().reservations).toEqual([]);
      const [statement] = query.mock.calls.find(([sql]) =>
        sql.startsWith('INSERT INTO public.task_progress_updates'),
      )!;
      expect(statement).not.toContain('photo_bytes');
    },
  );

  it.each([
    ['COMPLETED', 'COMPLETED'],
    ['PROGRESS', 'IN_PROGRESS'],
  ])(
    'keeps %s without a photo independent of Drive',
    async (action, status) => {
      const { service, drive, snapshot } = fixture();
      const body = { action, note: 'Task update note' };
      await expect(
        service.progress('auth', companyId, taskId, body),
      ).resolves.toEqual({ id: taskId, status });
      expect(drive.reservePhotoFileId).not.toHaveBeenCalled();
      expect(drive.uploadTaskPhoto).not.toHaveBeenCalled();
      expect(snapshot().progress[0].slice(10)).toEqual([
        null,
        null,
        null,
        null,
        null,
        recordedAt,
      ]);
    },
  );

  it.each([
    ['invalid MIME', working, { ...upload, mimetype: 'image/png' }],
    [
      'oversized file',
      working,
      { ...upload, buffer: Buffer.alloc(maxCompletionPhotoBytes + 1) },
    ],
  ])('rejects %s before Drive', async (_label, body, picture) => {
    const { service, drive, query } = fixture();
    await expect(
      service.progress('auth', companyId, taskId, body, picture),
    ).rejects.toMatchObject({ status: 400 });
    expect(drive.reservePhotoFileId).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it.each(['PROGRESS', 'COMPLETED'])(
    'rejects a photo-only employee %s before reserving or uploading',
    async (action) => {
      const { service, drive, snapshot } = fixture();
      await expect(
        service.progress('auth', companyId, taskId, { action }, upload),
      ).rejects.toMatchObject({ status: 400 });
      expect(drive.reservePhotoFileId).not.toHaveBeenCalled();
      expect(drive.uploadTaskPhoto).not.toHaveBeenCalled();
      expect(snapshot().progress).toEqual([]);
    },
  );

  it.each([
    ['unauthorized role', 403],
    ['other company', 403],
    ['wrong task', 404],
    ['inactive assignment', 404],
    ['out-of-scope department', 404],
  ])('rejects %s before reserving or uploading', async (scenario, status) => {
    const { service, drive, target, authenticated } = fixture();
    if (scenario === 'unauthorized role')
      authenticated.mockResolvedValue({ ...actor, role: 'ADMIN' });
    if (scenario === 'inactive assignment') target.assignment = null;
    if (scenario === 'out-of-scope department') target.visible = false;
    await expect(
      service.progress(
        'auth',
        scenario === 'other company' ? otherId : companyId,
        scenario === 'wrong task' ? otherId : taskId,
        working,
        upload,
      ),
    ).rejects.toMatchObject({ status });
    expect(drive.reservePhotoFileId).not.toHaveBeenCalled();
    expect(drive.uploadTaskPhoto).not.toHaveBeenCalled();
  });

  it.each([
    ['membership lost', 403],
    ['assignment removed', 404],
    ['assignment replaced', 409],
    ['status changed', 409],
    ['department visibility lost', 404],
    ['daily checklist submitted', 409],
  ])(
    'rechecks %s after Drive before saving progress',
    async (scenario, status) => {
      const { service, drive, target, snapshot } = fixture();
      drive.uploadTaskPhoto.mockImplementationOnce(async () => {
        if (scenario === 'membership lost') target.companyAllowed = false;
        if (scenario === 'assignment removed') target.assignment = null;
        if (scenario === 'assignment replaced') target.assignment = otherId;
        if (scenario === 'status changed') {
          target.status = 'COMPLETED';
          target.completedAt = olderCompletion;
        }
        if (scenario === 'department visibility lost') target.visible = false;
        if (scenario === 'daily checklist submitted') target.submitted = true;
        return savedPhoto;
      });
      await expect(
        service.progress('auth', companyId, taskId, working, upload),
      ).rejects.toMatchObject({ status });
      expect(snapshot().progress).toEqual([]);
      expect(snapshot().reservations[0].drive_file_id).toBe(savedPhoto.fileId);
    },
  );

  it.each(['upload failed', 'permission failed'])(
    'keeps the reservation and progress uncommitted when %s',
    async (message) => {
      const { service, drive, snapshot } = fixture();
      drive.uploadTaskPhoto.mockRejectedValueOnce(
        new ServiceUnavailableException(message),
      );
      await expect(
        service.progress('auth', companyId, taskId, working, upload),
      ).rejects.toThrow(message);
      expect(snapshot().progress).toEqual([]);
      expect(snapshot().reservations[0].drive_file_id).toBe(savedPhoto.fileId);
      await service.progress('auth', companyId, taskId, working, upload);
      expect(drive.reservePhotoFileId).toHaveBeenCalledTimes(1);
      expect(
        drive.uploadTaskPhoto.mock.calls.map(([fileId]) => fileId),
      ).toEqual([savedPhoto.fileId, savedPhoto.fileId]);
      expect(snapshot().progress).toHaveLength(1);
    },
  );

  it.each(['EMPLOYEE', 'SUPERVISOR'] as const)(
    'reuses and deduplicates an uploaded completion after a rollback for %s',
    async (role) => {
      const { service, drive, target, authenticated, snapshot } = fixture();
      authenticated.mockResolvedValue({ ...actor, role });
      target.failCommit = true;
      const done = { action: 'COMPLETED', note: 'Completion note', requestKey };
      const retry =
        role === 'EMPLOYEE' ? done : { ...done, requestKey: otherId };
      await expect(
        service.progress('auth', companyId, taskId, done, upload),
      ).rejects.toThrow('Fixture database commit failed');
      expect(target.status).toBe('IN_PROGRESS');
      expect(snapshot().progress).toEqual([]);
      expect(snapshot().reservations[0].drive_file_id).toBe(savedPhoto.fileId);
      await service.progress('auth', companyId, taskId, retry, upload);
      target.submitted = true;
      await service.progress(
        'auth',
        companyId,
        taskId,
        role === 'EMPLOYEE' ? retry : { action: 'COMPLETED', note: done.note },
        upload,
      );
      expect(drive.reservePhotoFileId).toHaveBeenCalledTimes(1);
      expect(
        drive.uploadTaskPhoto.mock.calls.map(([fileId]) => fileId),
      ).toEqual([savedPhoto.fileId, savedPhoto.fileId]);
      expect(snapshot().progress).toHaveLength(1);
      expect(snapshot().reservations).toEqual([]);
      expect(target.status).toBe('COMPLETED');
    },
  );

  it('keeps separate photo links for different Employee Done requests with the same evidence', async () => {
    const { service, drive, snapshot } = fixture();
    const done = { action: 'COMPLETED', note: 'Same note', requestKey };
    const secondFileId = 'other-drive-file-id';
    drive.reservePhotoFileId
      .mockResolvedValueOnce(savedPhoto.fileId)
      .mockResolvedValueOnce(secondFileId);
    drive.uploadTaskPhoto.mockRejectedValueOnce(new Error('Upload failed'));

    await expect(
      service.progress('auth', companyId, taskId, done, upload),
    ).rejects.toThrow('Upload failed');
    await service.progress(
      'auth',
      companyId,
      taskId,
      { ...done, requestKey: otherId },
      upload,
    );
    await service.progress('auth', companyId, taskId, done, upload);

    expect(drive.reservePhotoFileId).toHaveBeenCalledTimes(2);
    expect(snapshot().progress.map((row) => [row[9], row[11]])).toEqual([
      [otherId, secondFileId],
      [requestKey, savedPhoto.fileId],
    ]);
    expect(snapshot().reservations).toEqual([]);
  });

  it('stores a photo on the Working event when reopening a task completed earlier today', async () => {
    const { service, target, snapshot } = fixture();
    target.status = 'COMPLETED';
    target.taskStatus = 'COMPLETED';
    target.completedAt = sameDayCompletion;
    await expect(
      service.progress('auth', companyId, taskId, working, upload),
    ).resolves.toEqual({ id: taskId, status: 'IN_PROGRESS' });
    expect(target.taskStatus).toBe('IN_PROGRESS');
    expect(target.completedAt).toBeNull();
    expect(snapshot().progress).toHaveLength(1);
    expect(snapshot().progress[0].slice(9)).toEqual([
      requestKey,
      upload.mimetype,
      savedPhoto.fileId,
      savedPhoto.webViewLink,
      upload.buffer.length,
      sha256,
      recordedAt,
    ]);
  });

  it('rejects changed fields or a removed photo on a reserved request key before further Drive calls', async () => {
    const { service, drive, snapshot } = fixture();
    drive.uploadTaskPhoto.mockRejectedValueOnce(
      new ServiceUnavailableException('upload failed'),
    );
    await expect(
      service.progress('auth', companyId, taskId, working, upload),
    ).rejects.toMatchObject({ status: 503 });
    await expect(
      service.progress(
        'auth',
        companyId,
        taskId,
        { ...working, note: 'Different note' },
        upload,
      ),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.progress('auth', companyId, taskId, working),
    ).rejects.toMatchObject({ status: 409 });
    expect(drive.reservePhotoFileId).toHaveBeenCalledTimes(1);
    expect(drive.uploadTaskPhoto).toHaveBeenCalledTimes(1);
    expect(snapshot().progress).toEqual([]);
  });

  it('replays a saved Working request and rejects different bytes on the same key', async () => {
    const { service, drive, snapshot } = fixture();
    const differentPhoto = {
      ...upload,
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd8]),
    };
    await service.progress('auth', companyId, taskId, working, upload);
    await service.progress('auth', companyId, taskId, working, upload);
    await expect(
      service.progress('auth', companyId, taskId, working, differentPhoto),
    ).rejects.toMatchObject({ status: 409 });
    expect(drive.reservePhotoFileId).toHaveBeenCalledTimes(1);
    expect(drive.uploadTaskPhoto).toHaveBeenCalledTimes(1);
    expect(snapshot().progress).toHaveLength(1);
  });
});

describe('employee daily quick updates', () => {
  it('appends Done, repeated Done, Working and final Done with one updated checklist task', async () => {
    const { service, target, query, snapshot } = fixture();
    const done = { action: 'COMPLETED', note: '  Packed  ', requestKey };
    const workAgain = {
      action: 'PROGRESS',
      note: '  Checking labels  ',
      requestKey: otherId,
    };
    await expect(
      service.progress('auth', companyId, taskId, done),
    ).resolves.toEqual({ id: taskId, status: 'COMPLETED' });
    await service.progress('auth', companyId, taskId, {
      action: done.action,
      note: done.note,
    });
    expect(target.taskStatus).toBe('COMPLETED');
    expect(target.completedAt).toBe(recordedAt);

    await expect(
      service.progress('auth', companyId, taskId, workAgain),
    ).resolves.toEqual({ id: taskId, status: 'IN_PROGRESS' });
    expect(target.taskStatus).toBe('IN_PROGRESS');
    expect(target.completedAt).toBeNull();
    await expect(service.dailyUpdate('auth', companyId)).resolves.toMatchObject(
      {
        eligibleTaskCount: 1,
        updatedTaskCount: 1,
        pendingTaskCount: 0,
        latestUpdates: [
          { taskId, note: 'Checking labels', status: 'PROGRESS' },
        ],
      },
    );

    await expect(
      service.progress('auth', companyId, taskId, done),
    ).resolves.toEqual({ id: taskId, status: 'IN_PROGRESS' });
    expect(snapshot().progress).toHaveLength(3);
    await expect(
      service.progress('auth', companyId, taskId, {
        action: 'COMPLETED',
        note: 'Labels verified',
      }),
    ).resolves.toEqual({ id: taskId, status: 'COMPLETED' });
    expect(target.taskStatus).toBe('COMPLETED');
    expect(target.completedAt).toBe(recordedAt);
    await expect(service.dailyUpdate('auth', companyId)).resolves.toMatchObject(
      {
        eligibleTaskCount: 1,
        updatedTaskCount: 1,
        pendingTaskCount: 0,
        latestUpdates: [
          { taskId, note: 'Labels verified', status: 'COMPLETED' },
        ],
      },
    );
    expect(snapshot().progress.map((row) => [row[2], row[4]])).toEqual([
      ['COMPLETED', 'Packed'],
      ['COMPLETED', 'Packed'],
      ['PROGRESS', 'Checking labels'],
      ['COMPLETED', 'Labels verified'],
    ]);
    expect(
      query.mock.calls.filter(([sql]) =>
        sql.includes("'employee-daily-update:'"),
      ),
    ).toHaveLength(4);
  });

  it.each(['PROGRESS', 'COMPLETED'] as const)(
    'blocks Employee %s after the daily receipt is saved',
    async (action) => {
      const { service, target, snapshot } = fixture();
      target.status = 'COMPLETED';
      target.taskStatus = 'COMPLETED';
      target.completedAt = sameDayCompletion;
      target.submitted = true;
      await expect(
        service.progress('auth', companyId, taskId, { ...working, action }),
      ).rejects.toThrow('Today’s task updates have already been submitted.');
      expect(snapshot().progress).toEqual([]);
      expect(target.status).toBe('COMPLETED');
    },
  );

  it.each(['PROGRESS', 'COMPLETED'] as const)(
    'blocks Employee %s on a task completed in an earlier India day',
    async (action) => {
      const { service, target, snapshot } = fixture();
      target.status = 'COMPLETED';
      target.taskStatus = 'COMPLETED';
      target.completedAt = olderCompletion;
      await expect(
        service.progress('auth', companyId, taskId, { ...working, action }),
      ).rejects.toMatchObject({ status: 409 });
      expect(snapshot().progress).toEqual([]);
      expect(target.completedAt).toBe(olderCompletion);
    },
  );

  it('keeps the Supervisor completion guard for Working even within the same India day', async () => {
    const { service, target, authenticated, query, snapshot } = fixture();
    authenticated.mockResolvedValue({ ...actor, role: 'SUPERVISOR' });
    target.status = 'COMPLETED';
    target.taskStatus = 'COMPLETED';
    target.completedAt = sameDayCompletion;
    await expect(
      service.progress('auth', companyId, taskId, working),
    ).rejects.toThrow('This assignment is already completed.');
    expect(snapshot().progress).toEqual([]);
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes("'employee-daily-update:'"),
      ),
    ).toBe(false);
  });
});
