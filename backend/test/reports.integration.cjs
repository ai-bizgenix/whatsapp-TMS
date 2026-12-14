'use strict';

const assert = require('node:assert/strict');
let taskReferenceSequence = 0;
const nextTaskReferenceId = () =>
  'TSK-' + (++taskReferenceSequence).toString(36).toUpperCase().padStart(6, '0');

module.exports = async function verifyReports({
  call,
  upgraded,
  adminSession,
  sharedSession,
  company,
  otherCompany,
  unauthorized,
  storeA,
  storeB,
  siteA,
  siteB,
  floor,
  stock,
  accountsA,
  accountsB,
  staff,
  excluded,
  linked,
  storeLeads,
}) {
  const endpoint = '/reports/daily-summary';
  const reportRequest = (
    query = {},
    session = adminSession,
    tenant = company.id,
  ) =>
    call('get', endpoint + '?' + new URLSearchParams(query), session, tenant);
  const report = async (query, tenant = company.id) =>
    (await reportRequest(query, adminSession, tenant).expect(200)).body;
  const dashboard = async (session = adminSession, companyId = company.id) =>
    (await call('get', '/dashboard', session, companyId).expect(200)).body;
  const staffRow = (value, employee) =>
    value.employeeTaskBreakdown.find(
      ({ employeeId }) => employeeId === employee,
    );
  const workload = (value, employee) => {
    const row = staffRow(value, employee);
    return row ? [row.pending, row.completed] : undefined;
  };
  const createEmployee = async (name, orgDepartmentId) =>
    (
      await call('post', '/employees', adminSession, company.id)
        .send({
          name,
          loginEnabled: false,
          roles: ['EMPLOYEE'],
          organizationDepartmentIds: [orgDepartmentId],
        })
        .expect(201)
    ).body;
  const zero = await createEmployee('No recorded work', floor.id);
  const second = await createEmployee('Report helper', floor.id);
  const former = await createEmployee('Former unfinished assignee', floor.id);
  const before = await dashboard();
  const firstLead = storeLeads[0].session;
  const floorInitial = before.departments.find(({ id }) => id === floor.id);

  const date = '2021-05-10';
  const nextDate = '2021-05-11';
  const start = '2021-05-09T18:30:00.000Z';
  const mid = '2021-05-10T10:00:00.000Z';
  const finished = '2021-05-10T11:00:00.000Z';
  const reassigned = '2021-05-10T12:00:00.000Z';
  const cutoff = '2021-05-10T18:30:00.000Z';
  const late = '2021-05-11T10:00:00.000Z';

  const task = async ({
    title,
    tenant = company,
    department,
    created = start,
    updated = created,
    completed = null,
  }) =>
    (
      await upgraded.query(
        `INSERT INTO public.tasks (
       company_id, created_by_user_id, origin, title, due_at, created_at, updated_at,
       department_id, status, started_at, completed_at, reference_id)
     VALUES ($1, $2, 'WEB', $3, '2099-01-01T00:00:00Z', $4, $5, $6,
        CASE WHEN $7::timestamptz IS NULL THEN 'IN_PROGRESS'::public.work_status ELSE 'COMPLETED' END,
        $4, $7, $8) RETURNING id`,
        [
          tenant.id,
          adminSession.id,
          title,
          created,
          updated,
          department?.id ?? null,
          completed,
          nextTaskReferenceId(),
        ],
      )
    )[0];
  const assign = async (
    work,
    employee,
    {
      tenant = company,
      assigned = start,
      completed = null,
      removed = null,
    } = {},
  ) =>
    (
      await upgraded.query(
        `INSERT INTO public.task_assignments (company_id, task_id, employee_id, assigned_by_user_id,
         assigned_at, started_at, completed_at, unassigned_at, status)
        VALUES ($1, $2, $3, $4, $5, $5, $6, $7,
          CASE WHEN $6::timestamptz IS NULL THEN 'IN_PROGRESS'::public.work_status ELSE 'COMPLETED' END) RETURNING id`,
        [
          tenant.id,
          work.id,
          employee,
          adminSession.id,
          assigned,
          completed,
          removed,
        ],
      )
    )[0];

  // Two assignees on one task and both endpoints of the IST report date.
  const group = await task({
    title: 'Task at range start',

    department: floor,
  });
  await assign(group, staff.id);
  await assign(group, second.id);
  const boundary = await task({
    title: 'Task at next midnight',

    department: stock,
    created: cutoff,
  });
  await assign(boundary, excluded.id, { assigned: cutoff });
  const earlier = await task({
    title: 'Task before range',
    created: '2021-05-09T18:29:59.999Z',
  });
  await assign(earlier, excluded.id, { assigned: '2021-05-09T18:29:59.999Z' });

  // The current task state and current employee differ from the earlier work.
  const moved = await task({
    title: 'Reassigned after employee completion',

    department: stock,
    updated: late,
  });
  const previous = await assign(moved, staff.id, {
    completed: finished,
    removed: reassigned,
  });
  await assign(moved, excluded.id, { assigned: reassigned });
  // Automatic start is enough for company-wide attribution without a progress event.
  await assign(moved, former.id, { removed: reassigned });
  await upgraded.query(
    `INSERT INTO public.task_progress_updates (company_id, assignment_id, kind, source, recorded_by_user_id,
       occurred_at, recorded_at, employee_name, department_id)
     SELECT $1, $2, 'COMPLETED', 'WEB', m.user_id, $3, $3, $4, $5
     FROM public.company_memberships m WHERE m.company_id = $1 AND m.employee_id = $6`,
    [
      company.id,
      previous.id,
      finished,
      staff.name,
      floor.id,
      staff.id,
    ],
  );
  const afterCutoff = await task({
    title: 'Finished after the selected day',
    created: mid,
    updated: late,
    completed: late,
  });
  await assign(afterCutoff, staff.id, { assigned: mid, completed: late });
  const legacy = await task({
    title: 'Legacy completion without a department',
    created: mid,
    updated: finished,
    completed: finished,
  });
  await assign(legacy, second.id, { assigned: mid, completed: finished });

  for (const department of [accountsA, accountsB]) {
    const work = await task({
      title: 'Estate report fixture',
      tenant: otherCompany,
      department,
    });
    await assign(work, linked.employeeId, { tenant: otherCompany });
  }

  const admin = await dashboard();
  const employee = admin.employees.find(({ id }) => id === zero.id);
  assert.deepEqual(
    [employee.inProgress, employee.completed],
    [0, 0],
  );
  assert.equal(
    admin.departments.find(({ id }) => id === floor.id).inProgress,
    floorInitial.inProgress + 1,
  );
  assert.ok(
    admin.departments.some(
      ({ id, subcategoryName }) => id === stock.id && subcategoryName === 'Store B',
    ),
  );
  assert.ok(!admin.employees.some(({ id }) => id === linked.employeeId));
  const lead = await dashboard(firstLead);
  assert.equal(lead.employees, undefined);
  assert.deepEqual(
    lead.departments.map(({ id }) => id),
    [floor.id],
  );
  assert.equal(lead.departments[0].inProgress, floorInitial.inProgress + 1);
  await call('get', '/dashboard', sharedSession, company.id).expect(403);
  await call('get', '/dashboard', firstLead, otherCompany.id).expect(403);
  const switched = await dashboard(adminSession, otherCompany.id);
  assert.ok(switched.employees.some(({ id }) => id === linked.employeeId));
  assert.ok(!switched.employees.some(({ id }) => id === staff.id));
  assert.equal(
    switched.departments.filter(({ name }) => name === 'Accounts').length,
    2,
  );

  const day = await report({ startDate: date });
  assert.deepEqual(day.period, { startDate: date, endDate: date });
  assert.equal(day.totalPendingTasks, 3);
  assert.deepEqual(workload(day, staff.id), [2, 1]);
  assert.deepEqual(workload(day, second.id), [1, 1]);
  assert.deepEqual(workload(day, excluded.id), [1, 0]);
  assert.equal(workload(day, zero.id), undefined);
  assert.deepEqual(workload(day, former.id), [0, 0]);
  const consecutive = await report({ startDate: date, endDate: nextDate });
  assert.equal(consecutive.totalPendingTasks, 3);
  assert.deepEqual(workload(consecutive, staff.id), [1, 2]);
  assert.deepEqual(workload(consecutive, excluded.id), [2, 0]);
  const following = await report({ startDate: nextDate });
  assert.equal(following.totalPendingTasks, 1);
  assert.deepEqual(workload(following, excluded.id), [1, 0]);
  const empty = await report({ startDate: '2021-05-08' });
  assert.equal(empty.totalPendingTasks, 0);
  assert.deepEqual(empty.employeeTaskBreakdown, []);

  const floorReport = await report({
    startDate: date,

    departmentId: floor.id,
  });
  assert.equal(floorReport.totalPendingTasks, 1);
  assert.deepEqual(workload(floorReport, staff.id), [1, 1]);
  assert.deepEqual(workload(floorReport, second.id), [1, 0]);
  assert.equal(workload(floorReport, excluded.id), undefined);
  assert.equal(workload(floorReport, former.id), undefined);
  assert.deepEqual(
    floorReport.departmentName,
    'Floor',
  );
  const stockReport = await report({ startDate: date, departmentId: stock.id });
  assert.equal(stockReport.totalPendingTasks, 0);
  assert.deepEqual(stockReport.employeeTaskBreakdown, []);
  const live = await report({ departmentId: floor.id });
  assert.equal(live.period, null);
  assert.deepEqual(workload(live, zero.id), [0, 0]);
  assert.equal(workload(live, excluded.id), undefined);

  for (const department of [accountsA, accountsB]) {
    const site = await report(
      { startDate: date, departmentId: department.id },
      otherCompany.id,
    );
    assert.equal(site.totalPendingTasks, 1);
    assert.deepEqual(workload(site, linked.employeeId), [1, 0]);
    assert.equal(workload(site, staff.id), undefined);
  }
  const siteCompany = await report({ startDate: date }, otherCompany.id);
  assert.equal(siteCompany.totalPendingTasks, 2);
  assert.deepEqual(workload(siteCompany, linked.employeeId), [2, 0]);

  for (const query of [
    { startDate: '2021-02-29' },
    { endDate: date },
    { startDate: nextDate, endDate: date },
    { startDate: '2021-05-10T00:00:00Z' },
    { departmentId: accountsA.id },
    { departmentId: 'bad' },
  ])
    await reportRequest(query).expect(400);
  await call(
    'get',
    endpoint + '?startDate=2021-05-10&startDate=2021-05-11',
    adminSession,
    company.id,
  ).expect(400);
  await reportRequest({ startDate: date }, firstLead).expect(403);
  await reportRequest({ startDate: date }, sharedSession).expect(403);
  await reportRequest(
    { startDate: date },
    adminSession,
    unauthorized.id,
  ).expect(403);
  console.log(
    'PASS: scoped dashboard overviews, date boundaries, reassignment attribution, and Store, Site and Department reports.',
  );
};
