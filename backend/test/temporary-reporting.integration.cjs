'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const ownPhoto = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ZcAAAAASUVORK5CYII=',
  'base64',
);
const reportPhoto = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);

module.exports = async function verifyTemporaryReporting({
  call, adminSession, company, otherCompany, floor, login, loginPassword, upgraded, storeLeads,
}) {
  const request = (method, path, actor = adminSession, companyId = company.id) =>
    call(method, path, actor, companyId);
  const [department] = await upgraded.query(
    `INSERT INTO public.departments (company_id, name, subcategory_id)
     SELECT company_id, 'Temporary reporting fixture', subcategory_id FROM public.departments
     WHERE company_id = $1 AND id = $2 RETURNING id`,
    [company.id, floor.id],
  );
  async function createPerson(label, role = 'EMPLOYEE') {
    const email = `temporary-reporting-${label.toLowerCase()}@handoff.invalid`;
    const { body } = await request('post', '/employees').send({
      name: `Reporting ${label}`, loginEnabled: true, loginEmail: email, password: loginPassword,
      roles: [role], organizationDepartmentIds: [department.id],
      ...(role === 'SUPERVISOR' ? { supervisorOrganizationDepartmentIds: [department.id] } : {}),
    }).expect(201);
    return { id: body.id, session: await login(email) };
  }
  const supervisor = await createPerson('supervisor', 'SUPERVISOR');
  const alice = await createPerson('Alice');
  const bob = await createPerson('Bob');
  const worker = (await request('post', '/temporary-employees').send({
    name: 'Temporary reporting worker', departmentId: department.id,
  }).expect(201)).body;
  const { localDate } = (await request('get', '/tasks/daily-update', alice.session).expect(200)).body;
  const mine = async (person) => (await request('get', '/tasks', person.session)
    .query({ employeeTab: 'active', page: 1, perPage: 25 }).expect(200)).body.items;
  const filtered = (actor, search, filters) => request('get', '/tasks', actor)
    .query({ employeeTab: 'active', page: 1, perPage: 1, search, ...filters });
  const submit = (person) => request('post', '/tasks/daily-update/submit', person.session).send({ localDate });
  const reviews = async (actor) => (await request('get', '/tasks/hierarchy', actor).expect(200)).body.items;
  const inbox = async (person) => (await request('get', '/task-reporting-notifications', person.session).expect(200)).body;
  const photoOf = async (id, actor) =>
    (await request('get', `/tasks/hierarchy/items/${id}/photo`, actor).expect(200)).body;

  async function forwarded(title, assignees, collector) {
    const { body: task } = await request('post', '/tasks').send({
      title, departmentId: department.id, assignedEmployeeIds: [supervisor.id, ...assignees],
    }).expect(201);
    const collectorBody = collector === undefined ? {} : { collectorEmployeeId: collector };
    const path = `/tasks/${task.id}`;
    const forward = () => request('post', path + '/forward', supervisor.session)
      .send({ temporaryEmployeeId: worker.id, ...collectorBody });
    const { body } = await forward().expect(200);
    assert.equal(body.added, true);
    assert.equal((await forward().expect(200)).body.added, false);
    const assignment = body.task.temporaryEmployees.find(({ id }) => id === worker.id);
    assert.ok(assignment);
    const assignmentPath = `${path}/temporary-assignments/${assignment.assignmentId}`;
    return { id: task.id, path, assignmentId: assignment.assignmentId, assignmentPath };
  }
  function change(task, previousRevision, next, actor = supervisor.session) {
    return request('patch', task.assignmentPath + '/report-collector', actor)
      .send({ revision: previousRevision, collectorEmployeeId: next });
  }
  function update(path, person, action, note, photo) {
    const send = request('post', path + '/progress', person.session);
    const key = randomUUID();
    return photo
      ? send.field('action', action).field('note', note).field('requestKey', key)
        .attach('photo', photo, { filename: 'report.png', contentType: 'image/png' })
      : send.send({ action, note, requestKey: key });
  }
  const receipts = (task) => upgraded.query(
    `SELECT * FROM public.temporary_reporting_submissions
     WHERE company_id = $1 AND task_id = $2 AND assignment_id = $3 ORDER BY submitted_at`,
    [company.id, task.id, task.assignmentId],
  );

  // The same employee owns one assignment and collects a report for another on this task.
  const mixed = await forwarded('Own work and a temporary report', [alice.id], alice.id);
  const mixedList = (workType) => filtered(alice.session, 'Own work and a temporary report', { workType });
  const allWork = (await mixedList('all').expect(200)).body;
  assert.equal(allWork.total, 1);
  assert.ok(allWork.items[0].ownAssignmentId);
  assert.equal(allWork.items[0].reportingAssignments[0].assignmentId, mixed.assignmentId);
  const ownWork = (await mixedList('tasks').expect(200)).body;
  assert.equal(ownWork.total, 1);
  assert.equal(ownWork.items[0].ownAssignmentId, allWork.items[0].ownAssignmentId);
  assert.deepEqual(ownWork.items[0].reportingAssignments, []);
  const collectedWork = (await mixedList('reports').expect(200)).body;
  assert.equal(collectedWork.total, 1);
  assert.equal(collectedWork.items[0].ownAssignmentId, null);
  assert.equal(collectedWork.items[0].reportingAssignments[0].assignmentId, mixed.assignmentId);
  const permanent = (await upgraded.query(
    `SELECT id FROM public.task_assignments WHERE company_id = $1 AND task_id = $2
     AND employee_id = $3 AND unassigned_at IS NULL`, [company.id, mixed.id, alice.id],
  ))[0];
  const ownership = () => upgraded.query(
    `SELECT id, employee_id, temporary_employee_id, assigned_by_user_id, unassigned_at
     FROM public.task_assignments WHERE company_id = $1 AND task_id = $2 ORDER BY id`,
    [company.id, mixed.id],
  );
  const initialRoster = await ownership();
  assert.equal(initialRoster.length, 3);
  assert.equal(initialRoster.find(({ id }) => id === mixed.assignmentId).temporary_employee_id, worker.id);
  assert.ok(initialRoster.find(({ employee_id }) => employee_id === supervisor.id).unassigned_at);
  const assistancePath = '/assistance/tasks/' + mixed.id;
  const reportContext = { reportingAssignmentId: mixed.assignmentId };
  const ownOptions = (await request('get', assistancePath, alice.session).expect(200)).body;
  const reportOptions = (await request('get', assistancePath, alice.session).query(reportContext).expect(200)).body;
  assert.deepEqual(ownOptions.recipients.map(({ id }) => id), [adminSession.id]);
  assert.deepEqual(reportOptions.recipients.map(({ id }) => id), [supervisor.session.id]);
  await request('get', assistancePath, alice.session).query({ reportingAssignmentId: 'invalid' }).expect(400);
  await request('get', assistancePath, alice.session).query({ reportingAssignmentId: permanent.id }).expect(404);
  await request('get', assistancePath, bob.session).query(reportContext).expect(404);
  await request('get', assistancePath, alice.session, otherCompany.id).query(reportContext).expect(403);
  await request('post', assistancePath, alice.session)
    .send({ ...reportContext, message: 'Please confirm the report details', recipientId: adminSession.id }).expect(403);
  const reportMessage = { ...reportContext, message: 'Please confirm the report details', recipientId: supervisor.session.id };
  const attempts = await Promise.all([1, 2].map(() => request('post', assistancePath, alice.session).send(reportMessage)));
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
  const conversationId = attempts.find(({ status }) => status === 201).body.id;
  const received = (await request('get', '/assistance/' + conversationId, supervisor.session).expect(200)).body;
  assert.equal(received.messages[0].content, reportMessage.message);
  await request('get', '/assistance/' + conversationId, adminSession).expect(404);
  await request('post', assistancePath, alice.session).send({ message: 'Second request for the task' }).expect(409);
  const detail = async (actor) => (await request('get', mixed.path, actor).expect(200)).body;
  const options = (await request('get', mixed.path + '/report-collectors', supervisor.session)
    .query({ assignmentId: mixed.assignmentId }).expect(200)).body.items;
  assert.deepEqual(options.map(({ employeeId }) => employeeId).sort(), [alice.id, bob.id].sort());
  assert.equal((await mine(alice)).filter(({ id }) => id === mixed.id).length, 1);
  assert.deepEqual((await detail(alice.session)).reportingAssignments.map(({ assignmentId }) => assignmentId), [mixed.assignmentId]);
  await update(mixed.assignmentPath, alice, 'PROGRESS', 'First collection attempt').expect(201);
  await change(mixed, 1, bob.id, alice.session).expect(403);
  await change(mixed, 1, bob.id, storeLeads[0].session).expect(404);
  await change(mixed, 1, bob.id).expect(200);
  await change(mixed, 1, bob.id).expect(200);
  assert.equal((await mixedList('reports').expect(200)).body.total, 0);
  assert.equal((await mixedList('tasks').expect(200)).body.total, 1);
  // Removed collectors retain their inbox history, but cannot use the report row.
  await request('get', assistancePath, alice.session).query(reportContext).expect(404);
  await request('post', assistancePath, alice.session).send(reportMessage).expect(404);
  await request('get', '/assistance/' + conversationId, alice.session).expect(200);
  await request('get', assistancePath, bob.session).expect(404);
  const collectorOnly = (await request('get', assistancePath, bob.session).query(reportContext).expect(200)).body;
  assert.deepEqual(collectorOnly.recipients.map(({ id }) => id), [supervisor.session.id]);
  assert.deepEqual(collectorOnly.conversations, []);
  await request('post', assistancePath, bob.session).send(reportMessage).expect(201);
  await change(mixed, 1, null).expect(409);
  assert.deepEqual((await detail(alice.session)).reportingAssignments, []);
  assert.ok((await mine(alice)).some(({ id }) => id === mixed.id));
  assert.ok((await mine(bob)).some(({ id }) => id === mixed.id));
  const stale = await update(mixed.assignmentPath, alice, 'PROGRESS', 'Removed collector');
  assert.ok([403, 404].includes(stale.status), `Stale update returned ${stale.status}`);
  const aliceNotices = await inbox(alice);
  const bobNotices = await inbox(bob);
  assert.deepEqual(aliceNotices.previews.map(({ kind }) => kind), ['REMOVED', 'ADDED']);
  assert.deepEqual(bobNotices.previews.map(({ kind }) => kind), ['ADDED']);
  const notice = bobNotices.previews[0];
  assert.equal(notice.assignmentId, mixed.assignmentId);
  await request('patch', `/task-reporting-notifications/${notice.id}/read`, alice.session).expect(404);
  await request('patch', `/task-reporting-notifications/${notice.id}/read`, bob.session).expect(200);
  assert.equal((await inbox(bob)).latestChangeId, notice.id);
  assert.equal((await inbox(bob)).unread, 0);

  await change(mixed, 2, alice.id).expect(200);
  assert.ok(!(await mine(bob)).some(({ id }) => id === mixed.id));
  await request('get', mixed.path, bob.session).expect(404);
  assert.deepEqual((await inbox(bob)).previews.map(({ kind }) => kind), ['REMOVED']);
  await update(mixed.path, alice, 'COMPLETED', 'My own work is done', ownPhoto).expect(201);
  // Alice's earlier delegated evidence must not count after Alice -> Bob -> Alice.
  await submit(alice).expect(409);
  await update(mixed.assignmentPath, alice, 'PROGRESS', 'Temporary work is still underway', reportPhoto).expect(201);
  await submit(alice).expect(200);
  await submit(alice).expect(200);
  await change(mixed, 3, null).expect(409);
  assert.deepEqual(await ownership(), initialRoster);
  const [published] = await receipts(mixed);
  assert.equal((await receipts(mixed)).length, 1);
  assert.equal(published.submitted_by_user_id, alice.session.id);
  assert.equal(published.supervisor_report_id, null);
  const delegated = (await reviews(supervisor.session)).find(({ id }) => id === published.hierarchy_item_id);
  assert.equal(delegated.stage, 'SUPERVISOR_REVIEW');
  assert.equal(delegated.assignmentId, mixed.assignmentId);
  assert.equal(delegated.progressUpdateId, published.progress_update_id);
  assert.equal(delegated.note, 'Temporary work is still underway');
  assert.equal(delegated.adminUserId, adminSession.id);
  const direct = (await reviews(adminSession)).find(({ assignmentId }) => assignmentId === permanent.id);
  assert.equal(direct.stage, 'ADMIN_REVIEW');
  assert.equal(direct.note, 'My own work is done');
  assert.notEqual(direct.progressUpdateId, delegated.progressUpdateId);
  assert.deepEqual(await photoOf(direct.id, adminSession), ownPhoto);
  assert.deepEqual(await photoOf(delegated.id, supervisor.session), reportPhoto);
  await request('get', `/tasks/hierarchy/items/${delegated.id}/photo`, bob.session).expect(404);
  await request('get', mixed.path, alice.session, otherCompany.id).expect(403);
  await request('post', '/tasks/hierarchy/rejections', supervisor.session).send({
    itemId: delegated.id, revision: delegated.revision, requestKey: randomUUID(),
    remark: 'Please check the work again.',
  }).expect(200);
  assert.equal((await reviews(alice.session)).find(({ id }) => id === delegated.id).stage, 'EMPLOYEE_REWORK');
  await change(mixed, 3, bob.id).expect(409);
  await submit(alice).expect(409);
  await update(mixed.assignmentPath, alice, 'PROGRESS', 'Rechecked the temporary work', reportPhoto).expect(201);
  await submit(alice).expect(200);
  const rechecked = (await reviews(supervisor.session)).find(
    ({ assignmentId, note }) => assignmentId === mixed.assignmentId && note === 'Rechecked the temporary work',
  );
  assert.equal(rechecked.stage, 'SUPERVISOR_REVIEW');
  assert.notEqual(rechecked.progressUpdateId, delegated.progressUpdateId);
  assert.equal((await reviews(adminSession)).find(({ id }) => id === direct.id).stage, 'ADMIN_REVIEW');

  // Omitted collector preserves the existing Self choice. Saving the Working note precedes submission.
  const self = await forwarded('Supervisor collects this report', [], undefined);
  await update(self.assignmentPath, supervisor, 'PROGRESS', 'I checked the temporary work').expect(201);
  assert.deepEqual(await receipts(self), []);
  await request('post', '/tasks/hierarchy/report', supervisor.session).send({ localDate, requestKey: randomUUID() }).expect(200);
  const selfReceipts = await receipts(self);
  assert.equal(selfReceipts.length, 1);
  assert.equal(selfReceipts[0].submitted_by_user_id, supervisor.session.id);
  assert.ok(selfReceipts[0].supervisor_report_id);
  assert.equal(selfReceipts[0].hierarchy_item_id, null);
  await change(self, 1, bob.id).expect(409);
  const handedOff = (await reviews(adminSession)).find(({ id }) => id === rechecked.id);
  assert.equal(handedOff.stage, 'ADMIN_REVIEW');
  assert.equal(handedOff.supervisorUserId, supervisor.session.id);
  assert.deepEqual(await photoOf(handedOff.id, adminSession), reportPhoto);
  await request('post', '/tasks/hierarchy/rejections').send({
    itemId: handedOff.id, revision: handedOff.revision, requestKey: randomUUID(),
    remark: 'Supervisor, please check the temporary report again.',
  }).expect(200);
  assert.equal((await reviews(supervisor.session)).find(({ id }) => id === handedOff.id).stage, 'SUPERVISOR_REWORK');
  assert.equal((await inbox(alice)).previews.filter(({ assignmentId }) => assignmentId === self.assignmentId).length, 0);

  // Whichever write acquires the workflow lock first must determine both the collector and the receipt.
  const racing = await forwarded('Submit while the collector changes', [], bob.id);
  await update(racing.assignmentPath, bob, 'COMPLETED', 'Checked before the change').expect(201);
  const [changed, submitted] = await Promise.all([change(racing, 1, alice.id), submit(bob)]);
  const [responsibility] = await upgraded.query(
    `SELECT collector_employee_id, revision FROM public.temporary_reporting_responsibilities
     WHERE company_id = $1 AND assignment_id = $2`, [company.id, racing.assignmentId],
  );
  if (submitted.status === 200) {
    assert.equal(changed.status, 409);
    assert.equal(responsibility.collector_employee_id, bob.id);
    assert.equal(responsibility.revision, 1);
    const saved = await receipts(racing);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].submitted_by_user_id, bob.session.id);
  } else {
    assert.equal(submitted.status, 409);
    assert.equal(changed.status, 200);
    assert.equal(responsibility.collector_employee_id, alice.id);
    assert.equal(responsibility.revision, 2);
    assert.deepEqual(await receipts(racing), []);
    // Alice has a frozen daily receipt; this newly delegated assignment still accepts fresh evidence.
    await update(racing.assignmentPath, alice, 'COMPLETED', 'Rechecked after the handoff').expect(201);
    await submit(alice).expect(200);
    const saved = await receipts(racing);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].submitted_by_user_id, alice.session.id);
  }

  // Two Supervisor source assignments can each forward work on the same task.
  const secondSupervisor = await createPerson('second-supervisor', 'SUPERVISOR');
  const secondWorker = (await request('post', '/temporary-employees').send({
    name: 'Second temporary reporting worker', departmentId: department.id,
  }).expect(201)).body;
  const firstTarget = await forwarded('Collect both temporary reports', [secondSupervisor.id], alice.id);
  const secondForward = await request('post', firstTarget.path + '/forward', secondSupervisor.session)
    .send({ temporaryEmployeeId: secondWorker.id, collectorEmployeeId: alice.id }).expect(200);
  const secondAssignment = secondForward.body.task.temporaryEmployees.find(({ id }) => id === secondWorker.id);
  const secondTarget = {
    id: firstTarget.id, assignmentId: secondAssignment.assignmentId,
    assignmentPath: `${firstTarget.path}/temporary-assignments/${secondAssignment.assignmentId}`,
  };
  assert.notEqual(firstTarget.assignmentId, secondTarget.assignmentId);
  const pair = (await mine(alice)).filter(({ id }) => id === firstTarget.id);
  assert.equal(pair.length, 1);
  assert.deepEqual(pair[0].reportingAssignments.map(({ assignmentId }) => assignmentId).sort(),
    [firstTarget.assignmentId, secondTarget.assignmentId].sort());
  const reportPeople = (await request('get', '/tasks/report-people', alice.session).expect(200)).body;
  assert.deepEqual(reportPeople.map(({ id }) => id).sort(), [worker.id, secondWorker.id].sort());
  const bobReportPeople = (await request('get', '/tasks/report-people', bob.session).expect(200)).body;
  assert.ok(!bobReportPeople.some(({ id }) => id === secondWorker.id));
  await request('get', '/tasks/report-people', supervisor.session).expect(403);
  const pairList = (filters) => filtered(alice.session, 'Collect both temporary reports', filters);
  assert.equal((await pairList({ workType: 'tasks' }).expect(200)).body.total, 0);
  for (const reportPersonId of [worker.id, secondWorker.id]) {
    const result = (await pairList({ workType: 'reports', reportPersonId, departmentId: department.id }).expect(200)).body;
    assert.equal(result.total, 1);
    assert.deepEqual(result.items.map(({ id }) => id), [firstTarget.id]);
    assert.deepEqual(result.items[0].reportingAssignments.map(({ temporaryEmployeeId }) => temporaryEmployeeId), [reportPersonId]);
  }
  assert.equal((await pairList({ reportPersonId: randomUUID() }).expect(200)).body.total, 0);
  await pairList({ reportPersonId: 'invalid' }).expect(400);
  await pairList({ workType: 'other' }).expect(400);
  await pairList({ workType: 'tasks', reportPersonId: worker.id }).expect(400);
  await request('get', '/tasks', supervisor.session).query({ reportPersonId: worker.id }).expect(403);
  await request('get', '/tasks', supervisor.session).query({ workType: 'reports' }).expect(403);
  await change(secondTarget, 1, bob.id, supervisor.session).expect(404);
  await update(firstTarget.assignmentPath, alice, 'COMPLETED', 'First worker finished', ownPhoto).expect(201);
  await submit(alice).expect(409);
  assert.deepEqual(await receipts(firstTarget), []);
  assert.deepEqual(await receipts(secondTarget), []);
  await update(secondTarget.assignmentPath, alice, 'PROGRESS', 'Second worker is working', reportPhoto).expect(201);
  await submit(alice).expect(200);
  assert.equal((await pairList({ reportPersonId: worker.id }).expect(200)).body.total, 0);
  assert.equal((await pairList({ employeeTab: 'done', reportPersonId: worker.id }).expect(200)).body.total, 1);
  assert.equal((await pairList({ employeeTab: 'done', reportPersonId: secondWorker.id }).expect(200)).body.total, 0);
  const [firstReceipt] = await receipts(firstTarget);
  const [secondReceipt] = await receipts(secondTarget);
  assert.notEqual(firstReceipt.progress_update_id, secondReceipt.progress_update_id);
  assert.deepEqual(await photoOf(firstReceipt.hierarchy_item_id, supervisor.session), ownPhoto);
  assert.deepEqual(await photoOf(secondReceipt.hierarchy_item_id, secondSupervisor.session), reportPhoto);
  await request('get', `/tasks/hierarchy/items/${firstReceipt.hierarchy_item_id}/photo`, secondSupervisor.session).expect(404);
  await request('get', `/tasks/hierarchy/items/${secondReceipt.hierarchy_item_id}/photo`, supervisor.session).expect(404);
  console.log('PASS: temporary report collection, reassignment, scoped notices, evidence and review routes.');
};
