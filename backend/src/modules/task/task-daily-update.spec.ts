import type { EntityManager } from 'typeorm';
import {
  checkOpenEmployeeDay,
  employeeDailySummary,
  parseDailyUpdateDate,
  readDailySubmissionReport,
  submitEmployeeDay,
} from './task-daily-update';

const scope = { companyId: 'company', employeeId: 'employee' };
const actorId = 'actor';
const currentDate = '2026-12-10';
const previousDate = '2026-12-09';
const observedAt = '2026-12-10 18:29:59.999999+00';
const nextRolloverAt = new Date('2026-12-10T18:30:00Z');
const taskIds = ['first-task', 'second-task'];
const row = {
  localDate: currentDate,
  currentDate,
  observedAt,
  nextRolloverAt,
  eligibleTaskIds: taskIds,
  updatedTaskCount: 2,
  latestUpdates: [],
  receipt: null,
};
const receipt = {
  localDate: currentDate,
  submittedAt: new Date('2026-12-10T18:29:59.999Z'),
  eligibleTaskCount: 2,
  updatedTaskCount: 2,
  eligibleTaskIds: taskIds,
};

function fixture() {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]]>();
  return { query, manager: { query } as unknown as EntityManager };
}

describe('employee daily update', () => {
  it('accepts optional calendar dates and rejects dates with invalid days or times', () => {
    expect(parseDailyUpdateDate(undefined)).toBeNull();
    expect(parseDailyUpdateDate('2028-02-29')).toBe('2028-02-29');
    for (const value of [
      '2026-02-29',
      '2026-12-10T00:00:00Z',
      '0000-01-01',
      null,
    ])
      expect(() => parseDailyUpdateDate(value)).toThrow('Enter a valid date');
  });

  it('reads a missed historical day without making it submittable', async () => {
    const { manager, query } = fixture();
    query.mockResolvedValueOnce([{ ...row, localDate: previousDate }]);
    await expect(
      employeeDailySummary(manager, scope, actorId, previousDate),
    ).resolves.toMatchObject({
      localDate: previousDate,
      nextRolloverAt: nextRolloverAt.toISOString(),
      status: 'NOT_SUBMITTED',
      eligibleTaskCount: 2,
      updatedTaskCount: 2,
      pendingTaskCount: 0,
      canSubmit: false,
      receipt: null,
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toEqual([
      scope.companyId,
      previousDate,
      scope.employeeId,
      actorId,
    ]);
  });

  it('rejects a date beyond the server current day', async () => {
    const { manager, query } = fixture();
    const future = '2026-12-11';
    query.mockResolvedValueOnce([{ ...row, localDate: future }]);
    await expect(
      employeeDailySummary(manager, scope, actorId, future),
    ).rejects.toMatchObject({ status: 400 });
  });

  it.each([
    ['no eligible tasks', [], 0],
    ['pending tasks', taskIds, 1],
  ])(
    'returns authoritative counts without inserting a receipt for %s',
    async (_label, eligibleTaskIds, updatedTaskCount) => {
      const { manager, query } = fixture();
      query
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ ...row, eligibleTaskIds, updatedTaskCount }]);
      await expect(
        submitEmployeeDay(manager, scope, actorId, null),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          status: 'NOT_SUBMITTED',
          eligibleTaskCount: eligibleTaskIds.length,
          updatedTaskCount,
          pendingTaskCount: eligibleTaskIds.length - updatedTaskCount,
          canSubmit: false,
          receipt: null,
        },
      });
      expect(query).toHaveBeenCalledTimes(2);
      expect(query.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
    },
  );

  it('requires a matching internal assignee for eligibility, progress and submission locks', async () => {
    const { manager, query } = fixture();
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { ...row, eligibleTaskIds: [], updatedTaskCount: 0 },
      ]);

    await expect(
      submitEmployeeDay(manager, scope, actorId, currentDate, true),
    ).rejects.toMatchObject({
      status: 409,
      response: { eligibleTaskCount: 0, canSubmit: false, receipt: null },
    });

    const [lockTasks, lockParameters] = query.mock.calls[1];
    const [eligibility, eligibilityParameters] = query.mock.calls[3];
    expect(lockTasks).toContain('AND a.employee_id = $3');
    expect(lockParameters).toEqual([
      scope.companyId,
      currentDate,
      scope.employeeId,
      actorId,
    ]);
    expect(eligibility.match(/a\.employee_id = \$3/g)).toHaveLength(3);
    expect(eligibility).toContain(
      'current_assignment.employee_id = a.employee_id',
    );
    expect(eligibilityParameters).toEqual([
      scope.companyId,
      currentDate,
      scope.employeeId,
      actorId,
    ]);
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('saves the eligible set once and returns the existing receipt on retry', async () => {
    const { manager, query } = fixture();
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([receipt])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { ...row, eligibleTaskIds: [], updatedTaskCount: 0, receipt },
      ]);
    const first = await submitEmployeeDay(manager, scope, actorId, currentDate);
    const second = await submitEmployeeDay(
      manager,
      scope,
      actorId,
      currentDate,
    );
    expect(first).toMatchObject({
      status: 'SUBMITTED',
      eligibleTaskCount: 2,
      updatedTaskCount: 2,
      canSubmit: false,
      receipt: { ...receipt, submittedAt: receipt.submittedAt.toISOString() },
    });
    expect(second).toEqual(first);
    const inserts = query.mock.calls.filter(([sql]) =>
      sql.startsWith('INSERT INTO public.employee_daily_task_submissions'),
    );
    expect(inserts).toHaveLength(1);
    expect(inserts[0][1]).toEqual([
      scope.companyId,
      scope.employeeId,
      currentDate,
      observedAt,
      2,
      2,
      taskIds,
    ]);
  });

  it('rejects a stale dated submission without submitting the fresh cycle', async () => {
    const { manager, query } = fixture();
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...row, localDate: previousDate }])
      .mockResolvedValueOnce([row]);
    await expect(
      submitEmployeeDay(manager, scope, actorId, previousDate),
    ).rejects.toMatchObject({
      status: 409,
      response: { localDate: currentDate, canSubmit: true, receipt: null },
    });
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('counts only qualifying progress newer than the rejection of that employee’s review', async () => {
    const { manager, query } = fixture();
    query.mockResolvedValueOnce([{ ...row, updatedTaskCount: 1 }]);
    await expect(
      employeeDailySummary(manager, scope, actorId, currentDate, true),
    ).resolves.toMatchObject({ pendingTaskCount: 1, canSubmit: false });
    const [sql] = query.mock.calls[0];
    expect(sql).toContain(
      'b.local_date < b.kolkata_date OR (a.unassigned_at IS NULL AND p.recorded_at <= b.observed_at)',
    );
    expect(sql).toContain('rejected.employee_user_id = p.recorded_by_user_id');
    expect(sql).toContain("decision.event_type = 'SUPERVISOR_REJECTED'");
    expect(sql).toContain(
      "decision.event_type = 'ADMIN_REJECTED' AND decision.stage = 'EMPLOYEE_REWORK'",
    );
    expect(sql).toContain('decision.occurred_at >= p.recorded_at');
    expect(sql).toContain('decision.occurred_at < b.day_end');
  });

  it('locks tasks before the employee day and directly publishes only the receipt owner’s evidence', async () => {
    const { manager, query } = fixture();
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(taskIds.map((id) => ({ id })))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([receipt])
      .mockResolvedValueOnce([]);
    await expect(
      submitEmployeeDay(manager, scope, actorId, currentDate, true),
    ).resolves.toMatchObject({
      status: 'SUBMITTED',
      receipt: { eligibleTaskIds: taskIds },
    });
    const sql = query.mock.calls.map(([statement]) => statement);
    expect(sql[0]).toContain('task-hierarchy:');
    expect(sql[1]).toContain('ORDER BY t.id FOR UPDATE OF t');
    expect(sql[2]).toContain('employee-daily-update:');
    expect(sql[4]).toContain(
      'INSERT INTO public.employee_daily_task_submissions',
    );
    expect(sql[5]).toContain(
      'ON CONFLICT (company_id, progress_update_id) DO NOTHING',
    );
    expect(sql[5]).toContain('a.employee_id = $5');
    expect(sql[5]).toContain('member.user_id = $6');
    expect(sql[5]).toContain('p.assignment_id = a.id');
    expect(sql[5]).toContain("p.kind IN ('PROGRESS', 'COMPLETED')");
    expect(sql[5]).toContain('p.recorded_at <= b.submitted_at');
    expect(sql[5]).toContain(
      "CASE WHEN assigner.role = 'ADMIN' THEN 'ADMIN_REVIEW' ELSE 'SUPERVISOR_REVIEW' END",
    );
    expect(sql[5]).toContain('previous.assignment_id = created.assignment_id');
    expect(sql[5]).toContain('previous.supervisor_report_id IS NULL');
    expect(sql[5]).toContain("'EMPLOYEE_UPDATE_RECEIVED'");
    expect(sql[5]).not.toContain('FROM public.employee_daily_task_submissions');
    expect(query).toHaveBeenCalledTimes(6);
    expect(query.mock.calls[5][1]).toEqual([
      scope.companyId,
      currentDate,
      taskIds,
      observedAt,
      scope.employeeId,
      actorId,
    ]);
  });

  it('returns a frozen receipt without publishing the same contribution again', async () => {
    const { manager, query } = fixture();
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...row, receipt }]);
    await expect(
      submitEmployeeDay(manager, scope, actorId, currentDate, true),
    ).resolves.toMatchObject({ status: 'SUBMITTED' });
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('keeps the receipt but rejects a same-day resubmission before fresh rework is saved', async () => {
    const { manager, query } = fixture();
    const reworkTaskIds = [taskIds[1]];
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(reworkTaskIds.map((id) => ({ id })))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          ...row,
          receipt,
          eligibleTaskIds: reworkTaskIds,
          reworkTaskIds,
          updatedTaskCount: 0,
        },
      ]);
    await expect(
      submitEmployeeDay(manager, scope, actorId, currentDate, true),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        status: 'SUBMITTED',
        receipt: { eligibleTaskIds: taskIds },
        reworkTaskIds,
        eligibleTaskCount: 1,
        updatedTaskCount: 0,
        pendingTaskCount: 1,
        canSubmit: false,
      },
    });
    const [sql] = query.mock.calls[3];
    expect(sql).toContain('b.local_date = b.kolkata_date');
    expect(sql).toContain('a.employee_id = r.employee_id');
    expect(sql).toContain('rejected.assignment_id = a.id');
    expect(sql).toContain("decision.event_type = 'SUPERVISOR_REJECTED'");
    expect(sql).toContain('decision.occurred_at > r.submitted_at');
    expect(sql).toContain('progress.recorded_at > decision.occurred_at');
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('publishes only fresh same-day rework and leaves the original receipt frozen on retry', async () => {
    const { manager, query } = fixture();
    const reworkTaskIds = [taskIds[1]];
    const ready = {
      ...row,
      receipt,
      eligibleTaskIds: reworkTaskIds,
      reworkTaskIds,
      updatedTaskCount: 1,
    };
    const submitted = {
      ...row,
      receipt,
      eligibleTaskIds: [],
      reworkTaskIds: [],
      updatedTaskCount: 0,
    };
    query.mockResolvedValueOnce([ready]);
    await expect(
      employeeDailySummary(manager, scope, actorId, currentDate, true),
    ).resolves.toMatchObject({
      status: 'SUBMITTED',
      reworkTaskIds,
      canSubmit: true,
      eligibleTaskCount: 1,
      updatedTaskCount: 1,
      pendingTaskCount: 0,
      receipt: {
        eligibleTaskCount: 2,
        updatedTaskCount: 2,
        eligibleTaskIds: taskIds,
      },
    });
    query.mockClear();
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(reworkTaskIds.map((id) => ({ id })))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([ready])
      .mockResolvedValueOnce(reworkTaskIds.map((taskId) => ({ taskId })))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([submitted]);
    const first = await submitEmployeeDay(
      manager,
      scope,
      actorId,
      currentDate,
      true,
    );
    expect(first).toMatchObject({
      status: 'SUBMITTED',
      canSubmit: false,
      eligibleTaskCount: 2,
      updatedTaskCount: 2,
      receipt: { ...receipt, submittedAt: receipt.submittedAt.toISOString() },
    });
    expect(first).not.toHaveProperty('reworkTaskIds');
    const retry = await submitEmployeeDay(
      manager,
      scope,
      actorId,
      currentDate,
      true,
    );
    expect(retry).toEqual(first);
    const [publication, parameters] = query.mock.calls[4];
    expect(publication).toContain('INSERT INTO public.task_hierarchy_items');
    expect(publication).toContain(
      'AND (NOT (true) OR rejected.assignment_id = a.id)',
    );
    expect(parameters).toEqual([
      scope.companyId,
      currentDate,
      reworkTaskIds,
      observedAt,
      scope.employeeId,
      actorId,
    ]);
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('INSERT INTO public.employee_daily_task_submissions'),
      ),
    ).toBe(false);
    expect(
      query.mock.calls.filter(([sql]) =>
        sql.includes('INSERT INTO public.task_hierarchy_items'),
      ),
    ).toHaveLength(1);
  });

  it('requires a retry if a task became eligible outside the locked task roster', async () => {
    const { manager, query } = fixture();
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: taskIds[0] }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([row]);
    await expect(
      submitEmployeeDay(manager, scope, actorId, currentDate, true),
    ).rejects.toMatchObject({
      status: 409,
      response: { message: expect.stringContaining('eligible tasks changed') },
    });
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('uses the same transaction lock before accepting or rejecting a progress write', async () => {
    const { manager, query } = fixture();
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ recordedAt: observedAt, submitted: false }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ recordedAt: observedAt, submitted: true }]);
    await expect(checkOpenEmployeeDay(manager, scope)).resolves.toBe(
      observedAt,
    );
    await expect(checkOpenEmployeeDay(manager, scope)).rejects.toMatchObject({
      status: 409,
    });
    expect(query.mock.calls[0]).toEqual(query.mock.calls[2]);
    expect(query.mock.calls[0][1]).toEqual([scope.companyId, scope.employeeId]);
    expect(query.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
  });

  it('checks the locked completion date against the same Kolkata day as the receipt', async () => {
    const { manager, query } = fixture();
    const earlier = '2026-12-09 18:29:59.999999+00';
    query.mockResolvedValueOnce([]);
    query.mockResolvedValueOnce([
      { recordedAt: observedAt, submitted: false, outsideCompletionDay: true },
    ]);
    await expect(checkOpenEmployeeDay(manager, scope, earlier)).rejects.toThrow(
      'This assignment is already completed.',
    );
    expect(query.mock.calls[0][1]).toEqual([scope.companyId, scope.employeeId]);
    const [sql, parameters] = query.mock.calls[1];
    expect(parameters).toEqual([scope.companyId, scope.employeeId, earlier]);
    expect(sql).toContain('clock_timestamp() AS recorded_at');
    expect(sql).toContain(
      "local_date = (recorded_at AT TIME ZONE 'Asia/Kolkata')::date",
    );
    expect(sql).toMatch(
      /\(\$3::timestamptz AT TIME ZONE 'Asia\/Kolkata'\)::date\s*<>\s*\(recorded_at AT TIME ZONE 'Asia\/Kolkata'\)::date/,
    );
  });

  it('only bypasses the frozen day for the exact rework or unpublished late-forwarded assignment', async () => {
    const { manager, query } = fixture();
    const target = { taskId: taskIds[1], assignmentId: 'assignment', actorId };
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { recordedAt: observedAt, submitted: true, supplementalAllowed: true },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { recordedAt: observedAt, submitted: true, supplementalAllowed: false },
      ]);
    await expect(
      checkOpenEmployeeDay(manager, scope, null, target),
    ).resolves.toBe(observedAt);
    await expect(
      checkOpenEmployeeDay(manager, scope, null, target),
    ).rejects.toMatchObject({ status: 409 });
    const [sql, parameters] = query.mock.calls[1];
    expect(sql).toContain('a.task_id = $4 AND a.id = $5');
    expect(sql).toContain('a.unassigned_at IS NULL');
    expect(sql).toContain('placement.employee_id = a.employee_id');
    expect(sql).toContain('rejected.employee_user_id = $6');
    expect(sql).toContain('decision.occurred_at <= work_time.recorded_at');
    expect(sql).toContain('a.assigned_at > r.submitted_at');
    expect(sql).toContain('recipient.id = a.id');
    expect(sql).toContain("supervisor.role = 'SUPERVISOR'");
    expect(sql).toContain('published.assignment_id = a.id');
    expect(parameters).toEqual([
      scope.companyId,
      scope.employeeId,
      null,
      target.taskId,
      target.assignmentId,
      actorId,
    ]);
  });

  it('returns scoped submission status data for reporting', async () => {
    const { manager, query } = fixture();
    const employees = [
      {
        employeeId: 'first',
        employeeName: 'First',
        status: 'NOT_SUBMITTED',
        eligibleTaskCount: 2,
        submittedAt: null,
      },
      {
        employeeId: 'second',
        employeeName: 'Second',
        status: 'SUBMITTED',
        eligibleTaskCount: 1,
        submittedAt: '2026-12-09T10:00:00Z',
      },
    ];
    query
      .mockResolvedValueOnce([{ reporting: true }])
      .mockResolvedValueOnce([
        { localDate: previousDate, currentDate, employees },
      ]);
    await expect(
      readDailySubmissionReport(manager, scope.companyId, previousDate),
    ).resolves.toEqual({ localDate: previousDate, employees });
    const [sql, parameters] = query.mock.calls[1];
    expect(sql).toContain('GROUP BY tenure.employee_id');
    expect(sql).toContain(
      "m.employee_id = a.employee_id AND m.role = 'EMPLOYEE'",
    );
    expect(sql).toContain('FROM public.employees e CROSS JOIN bounds b');
    expect(parameters).toEqual([scope.companyId, previousDate]);
  });

  it('counts direct work and each collected report independently on the same task', async () => {
    const { manager, query } = fixture();
    const taskId = taskIds[0];
    const reportingWork = [
      { taskId, assignmentId: 'temporary-1', updateId: 'evidence-1' },
      { taskId, assignmentId: 'temporary-2', updateId: null },
    ];
    query.mockResolvedValueOnce([
      { ...row, eligibleTaskIds: [taskId], updatedTaskCount: 1, reportingWork },
    ]);
    await expect(
      employeeDailySummary(manager, scope, actorId, currentDate, true, true),
    ).resolves.toMatchObject({
      eligibleTaskCount: 3,
      updatedTaskCount: 2,
      pendingTaskCount: 1,
      canSubmit: false,
    });
    const [sql] = query.mock.calls[0];
    expect(sql).toContain('responsibility.collector_employee_id = $3');
    expect(sql).toContain('p.recorded_at >= tenure.since');
    expect(sql).toContain(
      "ORDER BY notice.revision DESC, (notice.kind = 'ADDED') DESC",
    );
    expect(sql).toContain('te.department_id = t.department_id');
    expect(sql).toContain('a.completed_at >= b.day_start OR NOT EXISTS');
  });

  it('adds each temporary assignment to the receipt and publishes its exact evidence to its Supervisor', async () => {
    const { manager, query } = fixture();
    const taskId = taskIds[0];
    const reportingWork = [
      { taskId, assignmentId: 'temporary', updateId: 'evidence' },
    ];
    const mixed = {
      ...row,
      eligibleTaskIds: [taskId],
      updatedTaskCount: 1,
      reportingWork,
    };
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: taskId }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([mixed])
      .mockResolvedValueOnce([
        { ...receipt, eligibleTaskIds: [taskId, taskId] },
      ])
      .mockResolvedValueOnce([
        { taskId, assignmentId: 'owned' },
        { taskId, assignmentId: 'temporary' },
      ]);
    await expect(
      submitEmployeeDay(manager, scope, actorId, currentDate, true, true),
    ).resolves.toMatchObject({
      eligibleTaskCount: 2,
      updatedTaskCount: 2,
      canSubmit: false,
      receipt: { eligibleTaskIds: [taskId, taskId] },
    });
    expect(query.mock.calls[4][1].slice(-3)).toEqual([2, 2, [taskId, taskId]]);
    const [sql, parameters] = query.mock.calls[5];
    expect(sql).toContain(
      'responsibility.supervisor_user_id, responsibility.admin_user_id',
    );
    expect(sql).toContain('INSERT INTO public.temporary_reporting_submissions');
    expect(parameters.slice(-2)).toEqual([['temporary'], ['evidence']]);
  });

  it('keeps the original receipt and requires the exact late reporting assignment to be published', async () => {
    const { manager, query } = fixture();
    const taskId = taskIds[0];
    const reportingWork = [
      { taskId, assignmentId: 'late-assignment', updateId: 'fresh-evidence' },
    ];
    const late = {
      ...row,
      receipt,
      eligibleTaskIds: [],
      updatedTaskCount: 0,
      reportingWork,
    };
    query.mockResolvedValueOnce([late]);
    await expect(
      employeeDailySummary(manager, scope, actorId, currentDate, true, true),
    ).resolves.toMatchObject({
      eligibleTaskCount: 1,
      canSubmit: true,
      editableReportingAssignmentIds: ['late-assignment'],
      receipt: { eligibleTaskCount: 2 },
    });
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: taskId }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([late])
      .mockResolvedValueOnce([
        { taskId, assignmentId: 'different-assignment' },
      ]);
    await expect(
      submitEmployeeDay(manager, scope, actorId, currentDate, true, true),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      query.mock.calls.some(([sql]) =>
        sql.startsWith('INSERT INTO public.employee_daily_task_submissions'),
      ),
    ).toBe(false);
  });

  it('checks late collection and rework against the assigned collector, including after a previous-day Done', async () => {
    const { manager, query } = fixture();
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        recordedAt: observedAt,
        submitted: true,
        supplementalAllowed: true,
        outsideCompletionDay: false,
      },
    ]);
    await expect(
      checkOpenEmployeeDay(
        manager,
        scope,
        previousDate,
        {
          taskId: taskIds[0],
          assignmentId: 'temporary',
          actorId,
        },
        true,
      ),
    ).resolves.toBe(observedAt);
    const [sql] = query.mock.calls[1];
    expect(sql).toContain(
      'submitted.task_id = $4 AND submitted.assignment_id = $5',
    );
    expect(sql).toContain('responsibility.collector_employee_id = $2');
    expect(sql).toContain('responsibility.changed_at > r.submitted_at');
    expect(sql).toContain('rejected.assignment_id = a.id');
  });
});
