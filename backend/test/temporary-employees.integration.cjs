'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

module.exports = async function verifyTemporaryEmployees({
  call,
  adminSession,
  company,
  otherCompany,
  floor,
  stock,
  accountsA,
  storeLeads,
  login,
  loginPassword,
  upgraded,
}) {
  const request = (method, path, session = adminSession, tenant = company) =>
    call(method, path, session, tenant.id);
  const [floorSupervisor, stockSupervisor] = storeLeads.map(
    ({ session }) => session,
  );
  const peerEmail = 'temporary-floor-peer@handoff.invalid';
  await request('post', '/employees')
    .send({
      name: 'Temporary fixture floor supervisor',
      roles: ['SUPERVISOR'],
      loginEnabled: true,
      loginEmail: peerEmail,
      password: loginPassword,
      organizationDepartmentIds: [floor.id],
      supervisorOrganizationDepartmentIds: [floor.id],
    })
    .expect(201);
  const peer = await login(peerEmail);
  const regular = await login('task-forwarding-alice@tms.invalid');
  const directory = '/temporary-employees';
  const name = 'Temporary fixture consultant';
  const { body: person } = await request('post', directory, floorSupervisor)
    .send({ name: `  ${name}  ` })
    .expect(201);
  assert.deepEqual(
    [person.name, person.companyId, person.departmentId, person.isActive],
    [name, company.id, floor.id, true],
  );
  assert.equal(person.createdByUserId, floorSupervisor.id);

  const { body: duplicate } = await request('post', directory)
    .send({ name, departmentId: floor.id })
    .expect(201);
  assert.equal(duplicate.name, person.name);
  assert.notEqual(duplicate.id, person.id);
  const personPath = `${directory}/${person.id}`;
  await request('post', directory, floorSupervisor)
    .send({ name, departmentId: stock.id })
    .expect(403);
  await request('post', directory)
    .send({ name, departmentId: accountsA.id })
    .expect(404);
  await request('get', directory, regular).expect(403);
  await request('get', personPath, stockSupervisor).expect(404);
  await request('get', personPath, floorSupervisor, otherCompany).expect(403);
  await request('get', personPath, adminSession, otherCompany).expect(404);
  const { body: sameDepartment } = await request('get', directory, peer).expect(
    200,
  );
  assert.deepEqual(
    new Set(sameDepartment.map(({ id }) => id)),
    new Set([person.id, duplicate.id]),
  );

  const daily = (date) =>
    request('get', '/tasks/daily-update', regular)
      .query(date ? { date } : {})
      .expect(200);
  const { body: dailyBefore } = await daily();
  const draft = {
    title: 'Temporary fixture task',
    departmentId: floor.id,
    temporaryEmployeeIds: [person.id],
  };
  await request('post', '/tasks', peer)
    .send({ ...draft, temporaryEmployeeIds: [randomUUID()] })
    .expect(400);
  await request('post', '/tasks', adminSession, otherCompany)
    .send({ ...draft, departmentId: accountsA.id })
    .expect(400);
  const { body: task } = await request('post', '/tasks', peer)
    .send(draft)
    .expect(201);
  const { body: detail } = await request(
    'get',
    `/tasks/${task.id}`,
    peer,
  ).expect(200);
  assert.deepEqual(detail.assignedEmployeeIds, []);
  assert.deepEqual(detail.temporaryEmployeeIds, [person.id]);
  assert.equal(detail.temporaryEmployees[0].canRecordProgress, true);
  assert.equal(detail.temporaryEmployees[0].latestProgress, null);
  const filteredTasks = (session) =>
    request('get', '/tasks', session).query({
      temporaryEmployeeId: person.id,
      page: 1,
      perPage: 1,
    });
  for (const session of [adminSession, peer]) {
    const { body } = await filteredTasks(session).expect(200);
    assert.equal(body.total, 1);
    assert.deepEqual(
      body.items.map(({ id }) => id),
      [task.id],
    );
  }
  const { body: hiddenTasks } =
    await filteredTasks(floorSupervisor).expect(200);
  assert.equal(hiddenTasks.total, 0);
  assert.deepEqual(hiddenTasks.items, []);
  const [assignment] = await upgraded.query(
    `SELECT id, employee_id, temporary_employee_id, assignment_type
     FROM public.task_assignments WHERE company_id = $1 AND task_id = $2`,
    [company.id, task.id],
  );
  assert.ok(assignment.id);
  assert.deepEqual(
    [
      assignment.employee_id,
      assignment.temporary_employee_id,
      assignment.assignment_type,
    ],
    [null, person.id, 'TEMPORARY'],
  );
  const history = (session) => request('get', `${personPath}/tasks`, session);
  for (const session of [adminSession, peer]) {
    const { body } = await history(session).expect(200);
    assert.deepEqual(
      body.items.map(({ id }) => id),
      [task.id],
    );
    assert.deepEqual(
      body.items[0].temporaryEmployeeAssignments.map(({ id }) => id),
      [assignment.id],
    );
    assert.equal(body.summary.activeTasks, 1);
    assert.equal(body.summary.remainingTasks, 1);
    assert.equal(body.summary.incompleteActiveTasks, 1);
  }
  const { body: hiddenHistory } = await history(floorSupervisor).expect(200);
  assert.deepEqual(hiddenHistory.items, []);
  assert.equal(hiddenHistory.summary.totalTasks, 0);
  assert.equal(hiddenHistory.summary.incompleteActiveTasks, 1);
  await history(stockSupervisor).expect(404);
  const progress = `/tasks/${task.id}/temporary-assignments/${assignment.id}/progress`;
  const progressHistory = `${personPath}/tasks/${task.id}/progress`;
  const note = 'Verified the first set of legal documents.';
  const update = { action: 'PROGRESS', note, requestKey: randomUUID() };
  await request('post', progress, floorSupervisor).send(update).expect(404);
  await request('post', progress, stockSupervisor).send(update).expect(404);
  await request('post', progress, regular).send(update).expect(403);
  await request('post', progress).send(update).expect(403);
  const { body: working } = await request('post', progress, peer)
    .send(update)
    .expect(201);
  const latestWorking = working.temporaryEmployees[0].latestProgress;
  assert.equal(latestWorking.note, note);
  assert.equal(latestWorking.status, 'PROGRESS');
  assert.equal(latestWorking.hasPhoto, false);
  await request('post', progress, peer)
    .send({
      action: 'INCOMPLETE',
      note: 'A signed page is outstanding.',
      incompleteReason: 'Awaiting signed page',
    })
    .expect(201);
  await request('get', progressHistory, floorSupervisor).expect(404);
  const { body: ledger } = await request('get', progressHistory).expect(200);
  assert.equal(ledger.total, 2);
  assert.equal(ledger.items[1].note, note);
  assert.equal(ledger.items[1].actorId, peer.id);
  assert.equal(ledger.items[1].previousStatus, 'IN_PROGRESS');
  assert.equal(ledger.items[1].newStatus, 'IN_PROGRESS');
  assert.ok(ledger.items[1].recordedAt);
  const { body: adminUpdates } = await request(
    'get',
    `/tasks/${task.id}/updates`,
  ).expect(200);
  assert.equal(adminUpdates.total, 2);
  assert.equal(adminUpdates.items[1].temporaryEmployeeId, person.id);
  assert.equal(latestWorking.updateId, adminUpdates.items[1].id);
  assert.equal(Date.parse(latestWorking.recordedAt), Date.parse(adminUpdates.items[1].recordedAt));
  const ownerList = (await filteredTasks(peer).expect(200)).body;
  assert.deepEqual(ownerList.items[0].temporaryEmployees[0].latestProgress, latestWorking);
  const adminList = (await filteredTasks(adminSession).expect(200)).body;
  assert.equal(Object.hasOwn(adminList.items[0].temporaryEmployees[0], 'latestProgress'), false);
  const { body: beforeArchive } = await history(adminSession).expect(200);
  assert.equal(beforeArchive.summary.totalTasks, 1);
  assert.equal(beforeArchive.summary.inProgressTasks, 0);
  assert.equal(beforeArchive.summary.remainingTasks, 1);
  assert.equal(
    beforeArchive.items[0].temporaryEmployeeAssignments[0].latestProgress
      .action,
    'INCOMPLETE',
  );
  await request('post', `/tasks/${task.id}/progress`)
    .send({ action: 'PROGRESS', note: 'Temporary fixture update' })
    .expect(403);
  await request('get', `/tasks/${task.id}`, regular).expect(404);
  const { body: dailyAfter } = await daily(dailyBefore.localDate);
  assert.equal(dailyAfter.eligibleTaskCount, dailyBefore.eligibleTaskCount);
  const [isolation] = await upgraded.query(
    `SELECT NOT EXISTS (SELECT FROM public.users WHERE display_name = $1) AS no_login,
            NOT EXISTS (SELECT FROM public.employees WHERE company_id = $2 AND name = $1) AS no_employee,
            NOT EXISTS (SELECT FROM public.whatsapp_messages WHERE company_id = $2 AND task_id = $3) AS no_message`,
    [name, company.id, task.id],
  );
  assert.deepEqual(isolation, {
    no_login: true,
    no_employee: true,
    no_message: true,
  });

  const { body: archived } = await request(
    'patch',
    `${personPath}/archive`,
    floorSupervisor,
  ).expect(200);
  assert.equal(archived.isActive, false);
  assert.ok(archived.archivedAt);
  assert.equal(archived.archivedByUserId, floorSupervisor.id);
  const { body: activeDirectory } = await request(
    'get',
    directory,
    peer,
  ).expect(200);
  assert.deepEqual(
    activeDirectory.map(({ id }) => id),
    [duplicate.id],
  );
  const { body: archivedDirectory } = await request('get', directory, peer)
    .query({ status: 'archived' })
    .expect(200);
  assert.deepEqual(
    archivedDirectory.map(({ id }) => id),
    [person.id],
  );
  await request('post', '/tasks', peer).send(draft).expect(400);
  const { body: archivedHistory } = await history(adminSession).expect(200);
  assert.deepEqual(
    archivedHistory.items.map(({ id }) => id),
    [task.id],
  );
  assert.equal(archivedHistory.summary.incompleteActiveTasks, 1);
  const { body: finished } = await request('post', progress, peer)
    .send({
      action: 'COMPLETED',
      note: 'The signed page arrived and review is complete.',
    })
    .expect(201);
  assert.equal(finished.status, 'COMPLETED');
  assert.equal(finished.temporaryEmployees[0].active, false);
  assert.equal(finished.temporaryEmployees[0].canRecordProgress, false);
  await request('post', progress, peer).send(update).expect(201);
  await request('post', progress, peer)
    .send({ action: 'PROGRESS', note: 'A closed assignment cannot reopen.' })
    .expect(409);
  const { body: completedLedger } = await request(
    'get',
    progressHistory,
    peer,
  ).expect(200);
  assert.equal(completedLedger.total, 3);
  assert.equal(completedLedger.items[0].previousStatus, 'IN_PROGRESS');
  assert.equal(completedLedger.items[0].newStatus, 'COMPLETED');

  const { body: restored } = await request(
    'patch',
    `${personPath}/restore`,
  ).expect(200);
  assert.deepEqual(
    [restored.id, restored.isActive, restored.archivedAt],
    [person.id, true, null],
  );
  const { body: secondTask } = await request('post', '/tasks', peer)
    .send({ ...draft, title: 'Restored temporary fixture task' })
    .expect(201);
  const { body: restoredHistory } = await history(adminSession).expect(200);
  assert.deepEqual(
    new Set(restoredHistory.items.map(({ id }) => id)),
    new Set([task.id, secondTask.id]),
  );
  assert.equal(restoredHistory.summary.completedTasks, 1);
  assert.equal(restoredHistory.summary.incompleteActiveTasks, 1);

  const { body: outside } = await request('post', directory)
    .send({ name: 'Outside Temporary forwarding candidate', departmentId: stock.id })
    .expect(201);
  const { body: archivedCandidate } = await request('post', directory, floorSupervisor)
    .send({ name: person.name })
    .expect(201);
  await request('patch', `${directory}/${archivedCandidate.id}/archive`, floorSupervisor).expect(200);
  const { body: handoffTask } = await request('post', '/tasks')
    .send({
      title: 'Temporary WEB forwarding fixture',
      departmentId: floor.id,
      assignedEmployeeIds: [storeLeads[0].leader.id],
      temporaryEmployeeIds: [duplicate.id],
    })
    .expect(201);
  const handoffPath = `/tasks/${handoffTask.id}`;
  const candidates = (session) => request('get', `${handoffPath}/forward-candidates`, session)
    .query({ assignmentType: 'TEMPORARY' });
  await candidates(adminSession).expect(403);
  await candidates(regular).expect(403);
  await candidates(peer).expect(404);
  assert.deepEqual((await candidates(floorSupervisor).query({ q: person.name }).expect(200)).body, {
    items: [{ temporaryEmployeeId: person.id, name: person.name }],
    hasMore: false,
  });
  const forward = (session, body) => request('post', `${handoffPath}/forward`, session).send(body);
  await forward(peer, { temporaryEmployeeId: person.id }).expect(404);
  await forward(floorSupervisor, { temporaryEmployeeId: outside.id }).expect(400);
  await forward(floorSupervisor, { temporaryEmployeeId: person.id, employeeId: regular.id }).expect(400);
  assert.equal((await forward(floorSupervisor, { temporaryEmployeeId: duplicate.id }).expect(200)).body.added, false);

  const [source] = await upgraded.query(
    `SELECT id FROM public.task_assignments WHERE company_id = $1 AND task_id = $2 AND employee_id = $3`,
    [company.id, handoffTask.id, storeLeads[0].leader.id],
  );
  const retries = await Promise.all([
    forward(floorSupervisor, { temporaryEmployeeId: person.id }).expect(200),
    forward(floorSupervisor, { temporaryEmployeeId: person.id }).expect(200),
  ]);
  assert.deepEqual(retries.map(({ body }) => body.added).sort(), [false, true]);
  const [saved] = retries.filter(({ body }) => body.added);
  const [target] = saved.body.task.forwardedTemporaryAssignments;
  assert.deepEqual(target, { assignmentId: target.assignmentId, temporaryEmployeeId: person.id, name: person.name });
  assert.equal(saved.body.task.forwardedByMe, true);
  assert.equal(saved.body.task.canForward, false);
  assert.equal(saved.body.task.canDelete, true);
  assert.deepEqual(saved.body.task.forwardedAssignments, []);
  assert.equal(saved.body.task.temporaryEmployees.find(({ id }) => id === person.id).canRecordProgress, true);
  const delegated = saved.body.task.temporaryEmployees.find(({ id }) => id === duplicate.id);
  assert.equal(delegated.canRecordProgress, true);
  assert.equal(delegated.assignedSupervisorUserId, floorSupervisor.id);
  await forward(floorSupervisor, { temporaryEmployeeId: outside.id }).expect(404);
  const adminHandoff = (await request('get', handoffPath).expect(200)).body;
  assert.equal(adminHandoff.isForwarded, true);
  assert.deepEqual(adminHandoff.forwardedTemporaryAssignments, [target]);

  const roster = await upgraded.query(
    `SELECT id, temporary_employee_id AS "temporaryEmployeeId", unassigned_at AS "unassignedAt"
       FROM public.task_assignments WHERE company_id = $1 AND task_id = $2`,
    [company.id, handoffTask.id],
  );
  assert.ok(roster.find(({ id }) => id === source.id).unassignedAt);
  assert.deepEqual(roster.filter(({ unassignedAt }) => !unassignedAt).map(({ temporaryEmployeeId }) => temporaryEmployeeId).sort(),
    [duplicate.id, person.id].sort());
  const [handoffAudit] = await upgraded.query(
    `SELECT new_assignees FROM public.task_assignment_history
     WHERE company_id = $1 AND task_id = $2 AND actor_user_id = $3 AND action = 'CHANGED'`,
    [company.id, handoffTask.id, floorSupervisor.id],
  );
  assert.deepEqual(handoffAudit.new_assignees.find(({ temporaryEmployeeId }) => temporaryEmployeeId === person.id).forwarding,
    { assignmentId: target.assignmentId, sourceAssignmentId: source.id });
  await request('patch', handoffPath).send({
    title: 'Stale task form',
    departmentId: floor.id,
    assignedEmployeeIds: [storeLeads[0].leader.id],
  }).expect(409);

  const mine = await request('get', '/tasks', floorSupervisor)
    .query({ work: 'mine', search: handoffTask.title, page: 1, perPage: 10 }).expect(200);
  assert.ok(mine.body.items.some(({ id }) => id === handoffTask.id));
  const team = await request('get', '/tasks', floorSupervisor)
    .query({ work: 'team', search: handoffTask.title, page: 1, perPage: 10 }).expect(200);
  assert.ok(!team.body.items.some(({ id }) => id === handoffTask.id));
  const handoffProgress = `${handoffPath}/temporary-assignments/${target.assignmentId}/progress`;
  const latestFor = (row, assignment) => row.temporaryEmployees
    .find(({ assignmentId }) => assignmentId === assignment.assignmentId).latestProgress;
  await request('post', handoffProgress, peer).send({ action: 'PROGRESS', note }).expect(404);
  const { body: workingHandoff } = await request('post', handoffProgress, floorSupervisor)
    .send({ action: 'PROGRESS', note }).expect(201);
  assert.equal(latestFor(workingHandoff, target).note, note);
  assert.equal(latestFor(workingHandoff, delegated), null);
  const doneNote = 'Finished the forwarded legal documents.';
  const { body: completedHandoff } = await request('post', handoffProgress, floorSupervisor)
    .send({ action: 'COMPLETED', note: doneNote }).expect(201);
  const latestDone = latestFor(completedHandoff, target);
  assert.equal(latestDone.note, doneNote);
  assert.equal(latestDone.status, 'COMPLETED');
  assert.notEqual(latestDone.updateId, latestFor(workingHandoff, target).updateId);
  const afterTemporaryDone = (await request('get', handoffPath, floorSupervisor).expect(200)).body;
  assert.equal(afterTemporaryDone.temporaryEmployees.find(({ id }) => id === person.id).status, 'COMPLETED');
  assert.deepEqual(latestFor(afterTemporaryDone, target), latestDone);
  assert.equal(latestFor(afterTemporaryDone, delegated), null);
  // The other active assignment still keeps the aggregate task open.
  assert.equal(afterTemporaryDone.status, 'IN_PROGRESS');
  await request('post', `${handoffPath}/temporary-assignments/${delegated.assignmentId}/progress`, floorSupervisor)
    .send({ action: 'COMPLETED', note }).expect(201);
  const doneHandoff = (await request('get', handoffPath, floorSupervisor).expect(200)).body;
  assert.equal(doneHandoff.status, 'COMPLETED');
  assert.deepEqual(latestFor(doneHandoff, target), latestDone);
  assert.equal(latestFor(doneHandoff, delegated).note, note);
  const delegatedHistory = await request('get', `${directory}/${duplicate.id}/tasks/${handoffTask.id}/progress`, floorSupervisor)
    .expect(200);
  assert.ok(delegatedHistory.body.items.some(({ assignmentId }) => assignmentId === delegated.assignmentId));
  const handoffUpdates = await request('get', `${handoffPath}/updates`, floorSupervisor).expect(200);
  assert.ok(handoffUpdates.body.items.some(({ assignmentId }) => assignmentId === delegated.assignmentId));
  const { body: single } = await request('post', '/tasks').send({
    title: 'Temporary-only handoff completion',
    departmentId: floor.id,
    assignedEmployeeIds: [storeLeads[0].leader.id],
  }).expect(201);
  const singlePath = `/tasks/${single.id}`;
  const { body: handedOff } = await request('post', `${singlePath}/forward`, floorSupervisor)
    .send({ temporaryEmployeeId: person.id }).expect(200);
  const [singleTemporary] = handedOff.task.forwardedTemporaryAssignments;
  await request('post', `${singlePath}/temporary-assignments/${singleTemporary.assignmentId}/progress`, floorSupervisor)
    .send({ action: 'COMPLETED', note }).expect(201);
  assert.equal((await request('get', singlePath, floorSupervisor).expect(200)).body.status, 'COMPLETED');
  const done = await request('get', '/tasks', floorSupervisor)
    .query({ work: 'mine', status: 'COMPLETED', search: single.title, page: 1, perPage: 10 }).expect(200);
  const doneRow = done.body.items.find(({ id }) => id === single.id);
  assert.ok(doneRow);
  assert.equal(latestFor(doneRow, singleTemporary).status, 'COMPLETED');
  assert.equal(latestFor(doneRow, singleTemporary).note, note);
  console.log(
    'PASS: Temporary employee directory, owner-only progress, archive history, and WEB forwarding.',
  );
};
