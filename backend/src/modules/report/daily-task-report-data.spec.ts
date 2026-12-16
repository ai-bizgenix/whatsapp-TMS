import {
  parseDailyTaskReportCode,
  parseDailyTaskReportDate,
  readDailyTaskReportData,
  resolveDailyTaskReportScope,
  type DailyTaskHierarchyUpdate,
} from './daily-task-report-data';

const companyId = '00000000-0000-0000-0000-000000000001';
const shopId = '00000000-0000-0000-0000-000000000002';
const scope = {
  code: 'PSA' as const,
  companyId,
  companyName: 'Paras Saree Art',
  shopId,
};

describe('daily task report input', () => {
  it.each(['PSA', 'PDC', 'AN'])('accepts %s', (code) => {
    expect(parseDailyTaskReportCode(code)).toBe(code);
  });

  it.each(['psa', 'PDC REPORT', ' AN', '', null, ['PSA']])(
    'rejects unknown code %p',
    (code) => {
      expect(() => parseDailyTaskReportCode(code)).toThrow(
        'Choose report code',
      );
    },
  );

  it('accepts a calendar date with a leap day', () => {
    expect(parseDailyTaskReportDate('2024-02-29')).toBe('2024-02-29');
  });

  it.each([
    '2026-02-29',
    '2026-4-01',
    '2026-12-07T00:00:00Z',
    '0000-01-01',
    null,
  ])('rejects invalid date %p', (date) => {
    expect(() => parseDailyTaskReportDate(date)).toThrow('valid report date');
  });
});

describe('daily task report data', () => {
  it('excuses a frozen roster at the report cutoff and retains earlier evidence', async () => {
    const row = {
      originals: [],
      forwards: [],
      frozenWork: 'ALL',
      updates: [],
    };
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ reschedules: true }])
      .mockResolvedValueOnce([
        row,
        {
          ...row,
          updates: [
            {
              personName: 'Maya',
              note: 'Checked stock before requesting a new deadline.',
            },
          ],
        },
        { ...row, frozenWork: null },
        { ...row, frozenWork: 'SOME' },
      ]);
    const report = await readDailyTaskReportData(
      { query },
      scope,
      '2026-12-07',
    );
    expect(report.tasks.map(({ updateText }) => updateText)).toEqual([
      'Frozen - no update required',
      'Maya: Checked stock before requesting a new deadline.',
      'No Update',
      'No update for active assignments',
    ]);
    const statement = query.mock.calls[1][0];
    expect(statement).toContain('hold_request.assignment_id = work.id');
    expect(statement).toContain('work.assigned_at <= snapshot.as_of');
    expect(statement).toContain('work.completed_at > snapshot.as_of');
    expect(statement).toContain("day_end - interval '1 microsecond'");
  });
  it('ties delegated review evidence to the submitting collector and retains the temporary worker’s name and photo', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([
        {
          hierarchyAvailable: true,
          temporaryAvailable: true,
          reportingAvailable: true,
        },
      ])
      .mockResolvedValueOnce([]);
    await readDailyTaskReportData({ query }, scope, '2026-12-07');
    const [statement] = query.mock.calls[1];
    expect(statement).toContain(
      'submitted.hierarchy_item_id = i.id AND submitted.progress_update_id = i.progress_update_id',
    );
    expect(statement).toContain(
      'submitted.submitted_by_user_id = i.employee_user_id',
    );
    expect(statement).toContain(
      "e.name || ' for ' || p.employee_name || ' (Temporary)'",
    );
    expect(statement).toContain(
      'submitted.progress_update_id = p.id AND submitted.supervisor_report_id IS NOT NULL',
    );
    expect(statement).toContain(
      'SELECT task_id, temporary_employee_id, id, recorded_at, "personName", note, photo_update_id, photo_link',
    );
  });
  it('adds temporary assignments and Supervisor notes without merging the internal forwarding roster', async () => {
    const temporaryAssignments = [
      {
        name: 'Tanu Patil',
        supervisorName: 'Sagar Shah',
        status: 'IN_PROGRESS',
        historical: false,
        archived: true,
      },
    ];
    const updates = [
      {
        personName: 'Sagar Shah for Tanu Patil (Temporary)',
        note: 'Incomplete: waiting for materials',
        photoUpdateId: null,
      },
    ];
    const query = jest
      .fn()
      .mockResolvedValueOnce([
        { hierarchyAvailable: false, temporaryAvailable: true },
      ])
      .mockResolvedValueOnce([
        {
          id: 'task',
          title: 'Pack orders',
          description: '',
          status: 'IN_PROGRESS',
          originalAssigner: 'Owner',
          originals: [{ employeeId: 'regular', name: 'Internal Employee' }],
          forwards: [],
          temporaryAssignments,
          updates,
        },
      ]);

    const result = await readDailyTaskReportData(
      { query },
      scope,
      '2026-12-07',
    );

    expect(result.tasks[0]).toMatchObject({
      originalAssigner: 'Owner',
      assignmentChains: [['Internal Employee']],
      temporaryAssignments,
      updateText:
        'Sagar Shah for Tanu Patil (Temporary): Incomplete: waiting for materials',
    });
    const [statement, parameters] = query.mock.calls[1];
    expect(statement).toContain("a.assignment_type = 'TEMPORARY'");
    expect(statement).toContain(
      'p.recorded_at >= bounds.day_start AND p.recorded_at < bounds.day_end',
    );
    expect(statement).toContain('recorder.id = p.recorded_by_user_id');
    expect(statement).toContain('te.company_id = a.company_id');
    expect(statement).not.toContain('FROM public.task_hierarchy_events');
    expect(parameters).toEqual([companyId, shopId, '2026-12-07']);
  });

  it('resolves a shop in the appropriate company from allowed membership IDs', async () => {
    const query = jest
      .fn()
      .mockResolvedValue([
        { companyId, companyName: scope.companyName, shopId },
      ]);
    await expect(
      resolveDailyTaskReportScope({ query }, 'PSA', [companyId]),
    ).resolves.toEqual(scope);
    expect(query).toHaveBeenCalledWith(expect.any(String), [
      'PARAS SAREE ART',
      [companyId],
      'PSA',
    ]);
  });

  it('resolves AN at the company level and leaves an unavailable company unresolved', async () => {
    const query = jest.fn().mockResolvedValue([]);
    await expect(
      resolveDailyTaskReportScope({ query }, 'AN', [companyId]),
    ).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledWith(expect.any(String), [
      'AN',
      [companyId],
      null,
    ]);
  });

  it('keeps forwarding and latest text alongside legacy and Drive photo-only updates', async () => {
    const updates = [
      {
        personName: 'Amit',
        note: 'Working today.\nPacking next.',
        photoUpdateId: null,
      },
      {
        personName: 'Amit',
        note: null,
        photoUpdateId: 'drive-photo-update',
        photoWebViewLink:
          'https://drive.google.com/file/d/report-photo/view?resourcekey=0-key%2Dwith%2Dencoding&usp=sharing',
      },
      { personName: 'Suresh', note: null, photoUpdateId: 'photo' },
    ];
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ hierarchyAvailable: false }])
      .mockResolvedValueOnce([
        {
          id: 'task',
          title: 'Pack orders',
          description: 'Include shipment slips.',
          status: 'IN_PROGRESS',
          originalAssigner: 'Owner',
          originals: [
            { employeeId: 'amit', name: 'Amit at assignment' },
            { employeeId: 'priya', name: 'Priya' },
          ],
          forwards: [
            {
              sourceId: 'a',
              sourceEmployeeId: 'amit',
              sourceName: 'Amit',
              recipientId: 'b',
              recipientName: 'Rahul',
            },
            {
              sourceId: 'b',
              sourceEmployeeId: 'rahul',
              sourceName: 'Rahul',
              recipientId: 'c',
              recipientName: 'Suresh',
            },
            {
              sourceId: 'b',
              sourceEmployeeId: 'rahul',
              sourceName: 'Rahul',
              recipientId: 'd',
              recipientName: 'Maya',
            },
          ],
          updates,
        },
        {
          id: 'legacy',
          title: 'Legacy task',
          description: '',
          status: 'IN_PROGRESS',
          originalAssigner: null,
          originals: [],
          forwards: [],
          updates: [],
        },
      ]);
    const result = await readDailyTaskReportData(
      { query },
      scope,
      '2026-12-07',
    );
    expect(query).toHaveBeenCalledWith(expect.any(String), [
      companyId,
      shopId,
      '2026-12-07',
    ]);
    expect(query.mock.calls[1][0]).not.toContain(
      'public.task_hierarchy_events',
    );
    expect(query.mock.calls[1][0]).not.toContain('public.temporary_employees');
    expect(result.tasks).toEqual([
      {
        id: 'task',
        title: 'Pack orders',
        description: 'Include shipment slips.',
        status: 'IN_PROGRESS',
        originalAssigner: 'Owner',
        originalAssigneeNames: ['Amit at assignment', 'Priya'],
        assignmentChains: [
          ['Priya'],
          ['Amit at assignment', 'Rahul', 'Suresh'],
          ['Amit at assignment', 'Rahul', 'Maya'],
        ],
        updates,
        updateText: 'Amit: Working today.\nPacking next.',
      },
      {
        id: 'legacy',
        title: 'Legacy task',
        description: '',
        status: 'IN_PROGRESS',
        originalAssigner: null,
        originalAssigneeNames: [],
        assignmentChains: [],
        updates: [],
        updateText: 'No Update',
      },
    ]);
  });

  it('keeps each original and role message in its own review cycle with separate legacy data', async () => {
    const original: DailyTaskHierarchyUpdate = {
      id: 'employee-progress',
      reviewItemId: 'review-one',
      assignmentId: 'assignment-one',
      role: 'EMPLOYEE',
      personName: 'Employee A',
      employeeName: 'Employee A',
      note: 'Original packing counts.',
      occurredAt: '2026-12-06T12:00:00Z',
      stage: 'SUPERVISOR_REWORK',
      kind: 'COMPLETED',
      photoUpdateId: 'employee-progress',
      photoWebViewLink: 'https://drive.google.com/file/d/photo/view',
    };
    const hierarchyUpdates: DailyTaskHierarchyUpdate[] = [
      original,
      {
        ...original,
        id: 'supervisor-note',
        role: 'SUPERVISOR',
        personName: 'Supervisor A',
        note: 'First shipment reviewed.',
        occurredAt: '2026-12-07T06:00:00Z',
        kind: 'SUPERVISOR_UPDATE',
        photoUpdateId: null,
        photoWebViewLink: undefined,
      },
      {
        ...original,
        id: 'admin-decision',
        role: 'ADMIN',
        personName: 'Admin A',
        note: 'Check the final seal numbers.',
        occurredAt: '2026-12-07T07:00:00Z',
        kind: 'ADMIN_REJECTED',
        photoUpdateId: null,
        photoWebViewLink: undefined,
      },
      {
        ...original,
        id: 'retained-note',
        reviewItemId: null,
        assignmentId: 'retained-assignment',
        role: 'SUPERVISOR',
        personName: 'Supervisor B',
        employeeName: null,
        note: 'Verified the retained shipment.',
        occurredAt: '2026-12-07T08:00:00Z',
        stage: null,
        kind: 'SUPERVISOR_UPDATE',
        photoUpdateId: null,
        photoWebViewLink: undefined,
      },
      {
        ...original,
        id: 'unsubmitted-employee-note',
        reviewItemId: null,
        note: 'Recounted the returned assignment.',
        occurredAt: '2026-12-07T09:00:00Z',
        stage: null,
        kind: 'PROGRESS',
        photoUpdateId: null,
        photoWebViewLink: undefined,
      },
    ];
    const legacyUpdate = {
      personName: 'Legacy worker',
      note: 'Finished another assignment.',
      photoUpdateId: null,
    };
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ hierarchyAvailable: true }])
      .mockResolvedValueOnce([
        {
          id: 'task',
          title: 'Pack orders',
          description: '',
          status: 'IN_PROGRESS',
          originalAssigner: 'Owner',
          originals: [{ employeeId: 'employee', name: 'Employee A' }],
          forwards: [],
          updates: [legacyUpdate],
          hierarchyUpdates,
        },
      ]);
    const result = await readDailyTaskReportData(
      { query },
      scope,
      '2026-12-07',
    );
    expect(result.tasks[0]).toMatchObject({
      updates: [legacyUpdate],
      updateText: 'Legacy worker: Finished another assignment.',
      hierarchyUpdates,
    });
    const [, [sql, params]] = query.mock.calls as [string, unknown[]][];
    expect(params).toEqual([companyId, shopId, '2026-12-07']);
    expect(sql).toContain('h.occurred_at < bounds.day_end');
    expect(sql).toContain('h.occurred_at >= bounds.day_start');
    expect(sql).toContain(
      "'SUPERVISOR_APPROVED', 'ADMIN_REJECTED', 'REVIEW_SUPERSEDED'",
    );
    expect(sql).toContain(
      'membership.company_id = h.company_id AND membership.user_id = h.actor_user_id',
    );
    expect(sql).toContain(
      'p.company_id = i.company_id AND p.assignment_id = i.assignment_id',
    );
    expect(sql).toContain(
      "member.user_id = p.recorded_by_user_id AND member.role = 'EMPLOYEE'",
    );
    expect(sql).toContain(
      'FROM latest_text n FULL JOIN latest_photo p ON p.id = n.id',
    );
    expect(sql).toContain(
      "represented.role = 'EMPLOYEE' AND represented.id = legacy.id",
    );
  });
});
