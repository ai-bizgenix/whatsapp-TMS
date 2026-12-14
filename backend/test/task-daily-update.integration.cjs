'use strict';

const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');

const dailyPath = '/tasks/daily-update';
const photo = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ZcAAAAASUVORK5CYII=',
  'base64',
);
const photoMime = 'image/png';

function neighboringDate(date, days) {
  const midnight = new Date(`${date}T00:00:00Z`);
  midnight.setUTCDate(midnight.getUTCDate() + days);
  return midnight.toISOString().slice(0, 10);
}

function assertCounts(summary, eligible, updated, status = 'NOT_SUBMITTED') {
  assert.deepEqual(
    [
      summary.eligibleTaskCount,
      summary.updatedTaskCount,
      summary.pendingTaskCount,
    ],
    [eligible, updated, eligible - updated],
  );
  assert.equal(summary.status, status);
}

async function verifyTaskDailyUpdate({
  call,
  adminSession,
  loginPassword,
  login,
  company,
  otherCompany,
  floor,
  stock,
  storeLeads,
  upgraded,
  drive,
}) {
  const request = (
    method,
    path,
    session = adminSession,
    companyId = company.id,
  ) => call(method, path, session, companyId);

  async function createEmployee(label, organizationDepartmentIds = [floor.id]) {
    const loginEmail = `daily-${label}@tms.invalid`;
    const { body: employee } = await request('post', '/employees')
      .send({
        name: `Daily ${label} employee`,
        roles: ['EMPLOYEE'],
        loginEnabled: true,
        loginEmail,
        password: loginPassword,
        organizationDepartmentIds,
      })
      .expect(201);
    return { ...employee, loginEmail, session: await login(loginEmail) };
  }

  const employee = await createEmployee('checklist');
  const coworker = await createEmployee('coworker');
  const [supervisor] = storeLeads;
  const daily = (session = employee.session, companyId) =>
    request('get', dailyPath, session, companyId);
  const submit = (session = employee.session, companyId) =>
    request('post', `${dailyPath}/submit`, session, companyId).send({});
  const submitDate = (localDate, session = employee.session) =>
    request('post', `${dailyPath}/submit`, session).send({ localDate });
  const dailyReport = (date, session = adminSession, companyId) =>
    request('get', '/reports/daily-summary', session, companyId).query({
      submissionDate: date,
    });
  const read = async () => (await daily().expect(200)).body;
  const draft = (title, assignee, departmentId = floor.id) => ({
    title,
    description: 'Daily update integration fixture',
    departmentId,
    assignedEmployeeIds: [assignee],
  });

  async function createTask(title, assignee = employee.id, departmentId) {
    const { body } = await request('post', '/tasks')
      .send(draft(title, assignee, departmentId))
      .expect(201);
    return body;
  }

  const progress = (task, body, session = employee.session) =>
    request('post', `/tasks/${task.id}/progress`, session).send(body);
  const history = async (task) =>
    (
      await request(
        'get',
        `/tasks/${task.id}/updates`,
        employee.session,
      ).expect(200)
    ).body.items;

  function upload(task, body, session = employee.session) {
    const send = request('post', `/tasks/${task.id}/progress`, session);
    for (const [name, value] of Object.entries(body)) send.field(name, value);
    return send.attach('photo', photo, {
      filename: 'daily.png',
      contentType: photoMime,
    });
  }

  async function backdateAssignment(task, assignedAt) {
    await upgraded.transaction(async (manager) => {
      await manager.query(
        `UPDATE public.tasks SET created_at = $3, started_at = $3
         WHERE company_id = $1 AND id = $2`,
        [company.id, task.id, assignedAt],
      );
      await manager.query(
        `UPDATE public.task_assignments SET assigned_at = $3, started_at = $3
         WHERE company_id = $1 AND task_id = $2 AND unassigned_at IS NULL`,
        [company.id, task.id, assignedAt],
      );
    });
  }

  await daily({ bearer: '' }).expect(401);
  await submit({ bearer: '' }).expect(401);
  for (const session of [adminSession, supervisor.session]) {
    await daily(session).expect(403);
    await submit(session).expect(403);
  }
  const supervisorTask = await createTask(
    'Supervisor retains existing progress behavior',
    supervisor.leader.id,
  );
  await progress(
    supervisorTask,
    { action: 'PROGRESS', quantityDone: 1 },
    supervisor.session,
  ).expect(201);
  await progress(
    supervisorTask,
    { action: 'COMPLETED' },
    supervisor.session,
  ).expect(201);
  await daily(employee.session, otherCompany.id).expect(403);
  await submit(employee.session, otherCompany.id).expect(403);

  const empty = await read();
  const today = empty.localDate;
  const yesterday = neighboringDate(today, -1);
  const tomorrow = neighboringDate(today, 1);
  assert.equal(
    new Date(empty.nextRolloverAt).toISOString(),
    new Date(`${tomorrow}T00:00:00+05:30`).toISOString(),
  );
  assertCounts(empty, 0, 0);
  assert.equal(empty.canSubmit, false);
  assert.equal(empty.receipt, null);
  assert.deepEqual(empty.latestUpdates, []);
  const zero = (await submit().expect(409)).body;
  assertCounts(zero, 0, 0);
  assert.equal(zero.receipt, null);
  await daily().query({ date: tomorrow }).expect(400);

  const carryover = await createTask('Carryover from Kolkata yesterday');
  await backdateAssignment(carryover, `${yesterday}T08:00:00+05:30`);
  await upgraded.query(
    `INSERT INTO public.task_progress_updates
       (company_id, assignment_id, kind, source, recorded_by_user_id, note, occurred_at, recorded_at)
     SELECT company_id, id, 'PROGRESS', 'WEB', $3, 'Worked on previous date', $4, $4
     FROM public.task_assignments WHERE company_id = $1 AND task_id = $2`,
    [
      company.id,
      carryover.id,
      employee.session.id,
      `${yesterday}T23:59:59+05:30`,
    ],
  );
  const previous = (await daily().query({ date: yesterday }).expect(200)).body;
  assert.equal(previous.localDate, yesterday);
  assertCounts(previous, 1, 1);
  assert.equal(previous.canSubmit, false);
  assert.equal(previous.receipt, null);
  assertCounts(await read(), 1, 0);
  const missed = (await submitDate(yesterday).expect(409)).body;
  assert.equal(missed.localDate, today);
  assertCounts(missed, 1, 0);
  await dailyReport(yesterday, employee.session).expect(403);
  const previousReport = (await dailyReport(yesterday).expect(200)).body
    .dailySubmissions;
  assert.equal(previousReport.localDate, yesterday);
  assert.deepEqual(
    previousReport.employees.find(
      ({ employeeId }) => employeeId === employee.id,
    ),
    {
      employeeId: employee.id,
      employeeName: employee.name,
      status: 'NOT_SUBMITTED',
      eligibleTaskCount: 1,
      submittedAt: null,
    },
  );

  const outcomes = await createTask('Working and Done on one task');
  const proof = await createTask('Photo evidence for daily progress');
  const retired = await createTask('Retired before the daily submission');
  const historicalComment = (
    await upgraded.query(
      `INSERT INTO public.task_comments (company_id, task_id, author_user_id, content)
       VALUES ($1, $2, $3, $4) RETURNING id, content`,
      [
        company.id,
        carryover.id,
        employee.session.id,
        'Preserve historical comment',
      ],
    )
  )[0];
  await request(
    'get',
    `/tasks/${carryover.id}/comments`,
    employee.session,
  ).expect(404);
  await request('post', `/tasks/${carryover.id}/comments`, employee.session)
    .send({ content: 'Retired route cannot write' })
    .expect(404);
  assert.deepEqual(
    await upgraded.query(
      'SELECT id, content FROM public.task_comments WHERE company_id = $1 AND task_id = $2',
      [company.id, carryover.id],
    ),
    [historicalComment],
  );

  for (const action of ['PROGRESS', 'COMPLETED']) {
    for (const note of [undefined, '', ' \t\n', 'x'.repeat(2001)]) {
      await progress(outcomes, { action, note, quantityDone: 1 }).expect(400);
    }
  }
  await progress(carryover, {
    action: 'INCOMPLETE',
    note: 'An incomplete event is not a daily update',
    incompleteReason: 'Fixture incomplete reason',
  }).expect(201);

  const anotherFileId = 'another-author-' + randomUUID();
  const anotherLink = `https://drive.google.com/file/d/${anotherFileId}/view?usp=sharing`;
  await upgraded.query(
    `INSERT INTO public.task_progress_updates (
       company_id, assignment_id, kind, source, recorded_by_user_id, note, occurred_at,
       photo_mime, photo_drive_file_id, photo_drive_web_view_link, photo_size_bytes, photo_sha256)
     SELECT company_id, id, 'PROGRESS', 'WEB', $3, 'Another actor', clock_timestamp(),
       $4, $5, $6, $7, $8
     FROM public.task_assignments WHERE company_id = $1 AND task_id = $2`,
    [
      company.id,
      carryover.id,
      coworker.session.id,
      photoMime,
      anotherFileId,
      anotherLink,
      photo.length,
      createHash('sha256').update(photo).digest('hex'),
    ],
  );
  await upgraded.query(
    `WITH historical_message AS (
       INSERT INTO public.whatsapp_messages
         (company_id, provider_channel_id, direction, kind, state, inbound_event_key, peer_number)
       VALUES ($1, 'daily-source-fixture', 'INBOUND', 'INBOUND_MESSAGE', 'PROCESSED', $3, '+12025550199')
       RETURNING id
     )
     INSERT INTO public.task_progress_updates
       (company_id, assignment_id, kind, source, source_message_id, note, occurred_at)
     SELECT a.company_id, a.id, 'PROGRESS', 'WHATSAPP', m.id, 'Old channel progress', clock_timestamp()
     FROM public.task_assignments a CROSS JOIN historical_message m
     WHERE a.company_id = $1 AND a.task_id = $2`,
    [company.id, carryover.id, randomUUID()],
  );

  const pending = (await submit().expect(409)).body;
  assertCounts(pending, 4, 0);
  assert.equal(pending.canSubmit, false);
  assert.ok(pending.message);
  assert.ok(!JSON.stringify(await read()).includes(anotherLink));
  assertCounts((await daily(coworker.session).expect(200)).body, 0, 0);
  assertCounts(
    (
      await daily()
        .query({
          page: 4,
          perPage: 1,
          status: 'COMPLETED',
          openOnly: 'true',
          search: 'unmatched',
        })
        .expect(200)
    ).body,
    4,
    0,
  );

  const work = {
    action: 'PROGRESS',
    note: '  First working update  ',
    requestKey: randomUUID(),
  };
  await progress(outcomes, work).expect(201);
  await progress(outcomes, work).expect(201);
  await progress(outcomes, {
    action: 'PROGRESS',
    note: 'x'.repeat(2000),
  }).expect(201);
  assertCounts(await read(), 4, 1);
  const done = {
    action: 'COMPLETED',
    note: 'Completed today',
  };
  const firstCompletion = await progress(outcomes, done).expect(201);
  assert.equal(firstCompletion.body.status, 'COMPLETED');
  assert.equal(firstCompletion.body.awaitingDailySubmission, true);
  assert.equal(
    (await progress(outcomes, done).expect(201)).body.status,
    'COMPLETED',
  );
  assertCounts(await read(), 4, 1);
  const reopen = {
    action: 'PROGRESS',
    note: '  Reopened before daily submission  ',
    requestKey: randomUUID(),
  };
  const reopened = await progress(outcomes, reopen).expect(201);
  assert.equal(reopened.body.status, 'IN_PROGRESS');
  assert.equal(reopened.body.awaitingDailySubmission, false);
  assert.equal(
    (await request('get', `/tasks/${outcomes.id}`).expect(200)).body.status,
    'IN_PROGRESS',
  );
  const openSummary = await read();
  assertCounts(openSummary, 4, 1);
  const openUpdate = openSummary.latestUpdates.find(
    ({ taskId }) => taskId === outcomes.id,
  );
  assert.equal(openUpdate.status, 'PROGRESS');
  assert.equal(openUpdate.note, 'Reopened before daily submission');

  assert.equal(
    (await progress(outcomes, done).expect(201)).body.status,
    'COMPLETED',
  );
  assert.equal(
    (await progress(outcomes, reopen).expect(201)).body.status,
    'COMPLETED',
  );
  const completedSummary = await read();
  assertCounts(completedSummary, 4, 1);
  const latestCompletion = completedSummary.latestUpdates.find(
    ({ taskId }) => taskId === outcomes.id,
  );
  assert.equal(latestCompletion.status, 'COMPLETED');
  assert.equal(latestCompletion.note, done.note);
  assert.deepEqual(
    (await history(outcomes)).map(({ action, note }) => [action, note]),
    [
      ['COMPLETED', done.note],
      ['PROGRESS', openUpdate.note],
      ['COMPLETED', done.note],
      ['COMPLETED', done.note],
      ['PROGRESS', 'x'.repeat(2000)],
      ['PROGRESS', work.note.trim()],
    ],
  );

  await progress(retired, {
    action: 'PROGRESS',
    note: 'Credit is removed when this task is reassigned',
  }).expect(201);
  assertCounts(await read(), 4, 2);
  await request('patch', `/tasks/${retired.id}`)
    .send(draft(retired.title, coworker.id))
    .expect(200);
  assertCounts(await read(), 3, 1);
  await progress(retired, {
    action: 'PROGRESS',
    note: 'The former assignee cannot update',
  }).expect(404);

  const photoWork = {
    action: 'PROGRESS',
    note: 'Photo from this update',
    requestKey: randomUUID(),
  };
  drive.failOnce();
  await upload(proof, photoWork).expect(503);
  assert.deepEqual(await history(proof), []);
  assertCounts(await read(), 3, 1);
  await upload(proof, photoWork).expect(201);
  assert.equal(drive.uploads.at(-1), drive.uploads.at(-2));
  assertCounts(await read(), 3, 2);
  const photographed = (await read()).latestUpdates.find(
    ({ taskId }) => taskId === proof.id,
  );
  assert.equal(photographed.updateId, (await history(proof))[0].id);
  assert.equal(photographed.status, 'PROGRESS');
  assert.equal(photographed.note, photoWork.note);
  assert.equal(photographed.hasPhoto, true);
  assert.equal(
    photographed.photoWebViewLink,
    `https://drive.google.com/file/d/${drive.uploads.at(-1)}/view?usp=sharing`,
  );

  await progress(proof, {
    action: 'PROGRESS',
    note: 'Newer event with no photo',
  }).expect(201);
  const newest = (await read()).latestUpdates.find(
    ({ taskId }) => taskId === proof.id,
  );
  assert.equal(newest.updateId, (await history(proof))[0].id);
  assert.equal(newest.note, 'Newer event with no photo');
  assert.equal(newest.hasPhoto, false);
  assert.equal(newest.photoWebViewLink, null);
  assert.ok(
    Date.parse(newest.recordedAt) >= Date.parse(photographed.recordedAt),
  );

  const finalUpdate = {
    action: 'COMPLETED',
    note: 'Daily fixture rejected final persistence',
    requestKey: randomUUID(),
  };
  await upgraded.query(
    `ALTER TABLE public.task_progress_updates ADD CONSTRAINT ck_daily_fixture_reject_progress
     CHECK (note IS DISTINCT FROM 'Daily fixture rejected final persistence') NOT VALID`,
  );
  try {
    const before = await history(carryover);
    await upload(carryover, finalUpdate).expect(500);
    assert.deepEqual(await history(carryover), before);
    assertCounts(await read(), 3, 2);
    assert.ok(drive.files.has(drive.uploads.at(-1)));
    const { body: assignment } = await request(
      'get',
      `/tasks/${carryover.id}`,
      employee.session,
    ).expect(200);
    assert.equal(assignment.status, 'IN_PROGRESS');
  } finally {
    await upgraded.query(
      'ALTER TABLE public.task_progress_updates DROP CONSTRAINT ck_daily_fixture_reject_progress',
    );
  }

  await upload(carryover, finalUpdate).expect(201);
  assert.equal(drive.uploads.at(-1), drive.uploads.at(-2));
  const ready = await read();
  assertCounts(ready, 3, 3);
  assert.equal(ready.canSubmit, true);
  assert.equal(ready.receipt, null);
  const [first, retry] = await Promise.all([
    submit().expect(200),
    submit().expect(200),
  ]);
  assertCounts(first.body, 3, 3, 'SUBMITTED');
  const { receipt } = first.body;
  assert.equal(receipt.localDate, today);
  assert.equal(receipt.eligibleTaskCount, 3);
  assert.equal(receipt.updatedTaskCount, 3);
  assert.ok(Number.isFinite(Date.parse(receipt.submittedAt)));
  assert.deepEqual(
    receipt.eligibleTaskIds.slice().sort(),
    [carryover.id, outcomes.id, proof.id].sort(),
  );
  assert.deepEqual(retry.body.receipt, receipt);

  const late = await createTask('Assigned after daily submission');
  await progress(late, {
    action: 'PROGRESS',
    note: 'A new assignment cannot change a submitted day',
  }).expect(409);
  await progress(proof, {
    action: 'COMPLETED',
    note: 'A submitted task cannot change today',
  }).expect(409);
  const frozenOutcomes = await history(outcomes);
  for (const action of ['PROGRESS', 'COMPLETED']) {
    await progress(outcomes, {
      action,
      note: 'A submitted completion cannot change today',
    }).expect(409);
  }
  assert.deepEqual(await history(outcomes), frozenOutcomes);
  const uploadsBeforeReplay = drive.uploads.length;
  await upload(carryover, finalUpdate).expect(201);
  await upload(carryover, {
    ...finalUpdate,
    note: 'Changed after successful save',
  }).expect(409);
  assert.equal(drive.uploads.length, uploadsBeforeReplay);
  await request('patch', `/tasks/${proof.id}`)
    .send(draft(proof.title, coworker.id))
    .expect(200);
  assertCounts(await read(), 3, 3, 'SUBMITTED');
  assert.equal((await read()).canSubmit, false);
  assert.deepEqual((await submit().expect(200)).body.receipt, receipt);
  const currentReport = (await dailyReport(today).expect(200)).body
    .dailySubmissions;
  const reported = currentReport.employees.find(
    ({ employeeId }) => employeeId === employee.id,
  );
  assert.equal(reported.status, 'SUBMITTED');
  assert.equal(reported.eligibleTaskCount, 3);
  assert.equal(
    new Date(reported.submittedAt).toISOString(),
    receipt.submittedAt,
  );
  const otherReport = (
    await dailyReport(today, adminSession, otherCompany.id).expect(200)
  ).body.dailySubmissions;
  assert.ok(
    !otherReport.employees.some(({ employeeId }) => employeeId === employee.id),
  );

  const stored = await upgraded.query(
    `SELECT eligible_task_ids FROM public.employee_daily_task_submissions
     WHERE company_id = $1 AND employee_id = $2 AND local_date = $3`,
    [company.id, employee.id, today],
  );
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0].eligible_task_ids, receipt.eligibleTaskIds);

  const overnight = await createEmployee('overnight');
  const frozen = await createTask(
    'Included in prior-day submission',
    overnight.id,
  );
  const afterSubmit = await createTask(
    'Late assignment on prior day',
    overnight.id,
  );
  const reopenedPriorDay = await createTask(
    'Reopened before prior-day submission',
    overnight.id,
  );
  await backdateAssignment(frozen, `${yesterday}T08:00:00+05:30`);
  await backdateAssignment(afterSubmit, `${yesterday}T18:00:00+05:30`);
  await backdateAssignment(reopenedPriorDay, `${yesterday}T08:00:00+05:30`);
  const priorCompletion = `${yesterday}T11:59:59+05:30`;
  await upgraded.transaction(async (manager) => {
    await manager.query(
      `UPDATE public.tasks SET status = 'COMPLETED', completed_at = $3
       WHERE company_id = $1 AND id = $2`,
      [company.id, frozen.id, priorCompletion],
    );
    await manager.query(
      `WITH completed AS (
         UPDATE public.task_assignments SET status = 'COMPLETED', completed_at = $3
         WHERE company_id = $1 AND task_id = $2 RETURNING company_id, id
       )
       INSERT INTO public.task_progress_updates
         (company_id, assignment_id, kind, source, recorded_by_user_id, note, occurred_at, recorded_at)
       SELECT company_id, id, 'COMPLETED', 'WEB', $4, 'Done on the prior date', $3, $3
       FROM completed`,
      [company.id, frozen.id, priorCompletion, overnight.session.id],
    );
  });
  await upgraded.query(
    `INSERT INTO public.task_progress_updates
       (company_id, assignment_id, kind, source, recorded_by_user_id, note, occurred_at, recorded_at)
     SELECT a.company_id, a.id, p.kind::public.progress_kind, 'WEB', $3, p.note, p.recorded_at, p.recorded_at
     FROM public.task_assignments a CROSS JOIN (VALUES
       ('COMPLETED', 'Completed yesterday', $4::timestamptz),
       ('PROGRESS', 'Reopened yesterday', $5::timestamptz)
     ) AS p(kind, note, recorded_at)
     WHERE a.company_id = $1 AND a.task_id = $2`,
    [
      company.id,
      reopenedPriorDay.id,
      overnight.session.id,
      `${yesterday}T10:00:00+05:30`,
      `${yesterday}T11:00:00+05:30`,
    ],
  );
  await upgraded.query(
    `INSERT INTO public.employee_daily_task_submissions
       (company_id, employee_id, local_date, submitted_at, eligible_task_count, updated_task_count, eligible_task_ids)
     VALUES ($1, $2, $3, $4, 2, 2, $5::uuid[])`,
    [
      company.id,
      overnight.id,
      yesterday,
      `${yesterday}T12:00:00+05:30`,
      [frozen.id, reopenedPriorDay.id].sort(),
    ],
  );
  const priorReceipt = (
    await daily(overnight.session).query({ date: yesterday }).expect(200)
  ).body;
  assertCounts(priorReceipt, 2, 2, 'SUBMITTED');
  assert.deepEqual(
    priorReceipt.receipt.eligibleTaskIds,
    [frozen.id, reopenedPriorDay.id].sort(),
  );
  assert.deepEqual(
    (await submitDate(yesterday, overnight.session).expect(200)).body.receipt,
    priorReceipt.receipt,
  );
  const nextCycle = (await daily(overnight.session).expect(200)).body;
  assert.equal(nextCycle.localDate, today);
  assertCounts(nextCycle, 2, 0);
  assert.equal(nextCycle.receipt, null);
  const carriedUpdate = nextCycle.latestUpdates.find(
    ({ taskId }) => taskId === reopenedPriorDay.id,
  );
  assert.equal(carriedUpdate.status, 'PROGRESS');
  assert.equal(carriedUpdate.note, 'Reopened yesterday');
  for (const action of ['PROGRESS', 'COMPLETED']) {
    const denied = await progress(
      frozen,
      { action, note: 'A prior-day completion cannot change today' },
      overnight.session,
    ).expect(409);
    assert.match(denied.body.message, /already completed/);
  }
  await progress(
    reopenedPriorDay,
    { action: 'PROGRESS', note: 'Carryover work recorded today' },
    overnight.session,
  ).expect(201);
  assertCounts((await daily(overnight.session).expect(200)).body, 2, 1);

  const placementEmployee = await createEmployee('department-access', [
    floor.id,
    stock.id,
  ]);
  const placementSession = placementEmployee.session;
  const inaccessible = await createTask(
    'Access removed before submission',
    placementEmployee.id,
  );
  const retained = await createTask(
    'Access retained until submission',
    placementEmployee.id,
    stock.id,
  );
  const currentPlacement = async () =>
    (await daily(placementSession).expect(200)).body;
  const changePlacements = (organizationDepartmentIds) =>
    request('patch', `/employees/${placementEmployee.id}`)
      .send({
        name: placementEmployee.name,
        loginEnabled: true,
        loginEmail: placementEmployee.loginEmail,
        organizationDepartmentIds,
      })
      .expect(200);

  await progress(
    retained,
    { action: 'PROGRESS', note: 'Stock work recorded' },
    placementSession,
  ).expect(201);
  const placementPending = await currentPlacement();
  assertCounts(placementPending, 2, 1);
  assert.equal(placementPending.canSubmit, false);
  assertCounts((await submit(placementSession).expect(409)).body, 2, 1);

  await changePlacements([stock.id]);
  const [inaccessibleAssignment] = await upgraded.query(
    `SELECT status, unassigned_at FROM public.task_assignments
     WHERE company_id = $1 AND task_id = $2 AND employee_id = $3`,
    [company.id, inaccessible.id, placementEmployee.id],
  );
  assert.deepEqual(inaccessibleAssignment, {
    status: 'IN_PROGRESS',
    unassigned_at: null,
  });
  await progress(
    inaccessible,
    { action: 'PROGRESS', note: 'No longer authorized' },
    placementSession,
  ).expect(404);
  const placementReady = await currentPlacement();
  assertCounts(placementReady, 1, 1);
  assert.equal(placementReady.canSubmit, true);
  const { receipt: placementReceipt } = (
    await submit(placementSession).expect(200)
  ).body;
  assert.deepEqual(placementReceipt.eligibleTaskIds, [retained.id]);

  await changePlacements([]);
  const placementFrozen = await currentPlacement();
  assertCounts(placementFrozen, 1, 1, 'SUBMITTED');
  assert.equal(placementFrozen.canSubmit, false);
  assert.deepEqual(placementFrozen.receipt, placementReceipt);
  assert.deepEqual(placementFrozen.latestUpdates, []);

  const reassigned = await createEmployee('reassigned');
  const restoredTask = await createTask(
    'Same-day reassignment requires current evidence',
    reassigned.id,
  );
  const readReassigned = async () =>
    (await daily(reassigned.session).expect(200)).body;
  await progress(
    restoredTask,
    { action: 'PROGRESS', note: 'Evidence on the first assignment' },
    reassigned.session,
  ).expect(201);
  const firstAssignment = await readReassigned();
  assertCounts(firstAssignment, 1, 1);
  const firstUpdateId = firstAssignment.latestUpdates[0].updateId;

  for (const employeeId of [coworker.id, reassigned.id]) {
    await request('patch', `/tasks/${restoredTask.id}`)
      .send(draft(restoredTask.title, employeeId))
      .expect(200);
  }
  assertCounts(await readReassigned(), 1, 0);
  assertCounts((await submit(reassigned.session).expect(409)).body, 1, 0);

  const freshNote = 'Fresh evidence on the restored assignment';
  await progress(
    restoredTask,
    { action: 'PROGRESS', note: freshNote },
    reassigned.session,
  ).expect(201);
  const reassignedReady = await readReassigned();
  assertCounts(reassignedReady, 1, 1);
  const freshUpdateId = reassignedReady.latestUpdates[0].updateId;
  assert.notEqual(freshUpdateId, firstUpdateId);
  const reassignedFrozen = (await submit(reassigned.session).expect(200)).body;
  assertCounts(reassignedFrozen, 1, 1, 'SUBMITTED');
  assert.deepEqual(reassignedFrozen.receipt.eligibleTaskIds, [restoredTask.id]);
  assert.deepEqual(
    (await submit(reassigned.session).expect(200)).body.receipt,
    reassignedFrozen.receipt,
  );
  assert.deepEqual(
    await upgraded.query(
      `SELECT i.progress_update_id AS "progressUpdateId", a.unassigned_at AS "unassignedAt"
     FROM public.task_hierarchy_items i
     JOIN public.task_assignments a ON a.company_id = i.company_id AND a.id = i.assignment_id
     WHERE i.company_id = $1 AND i.task_id = $2`,
      [company.id, restoredTask.id],
    ),
    [{ progressUpdateId: freshUpdateId, unassignedAt: null }],
  );

  console.log(
    'PASS: Employee daily checklist authorization, Kolkata dates, evidence, and durable submission.',
  );
}

module.exports = verifyTaskDailyUpdate;
