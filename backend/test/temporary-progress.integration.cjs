'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ZcAAAAASUVORK5CYII=',
  'base64',
);

module.exports = async function verifyDelegatedTemporaryProgress({
  call,
  adminSession,
  company,
  otherCompany,
  floor,
  storeLeads,
  login,
  upgraded,
  drive,
}) {
  const owner = storeLeads[0];
  const peer = await login('temporary-floor-peer@handoff.invalid');
  const regular = await login('task-forwarding-alice@tms.invalid');
  const request = (
    method,
    path,
    session = adminSession,
    selected = company.id,
  ) => call(method, path, session, selected);
  const [{ peerId, regularId }] = await upgraded.query(
    `SELECT max(employee_id::text) FILTER (WHERE user_id = $2) AS "peerId",
        max(employee_id::text) FILTER (WHERE user_id = $3) AS "regularId"
     FROM public.company_memberships WHERE company_id = $1`,
    [company.id, peer.id, regular.id],
  );
  assert.ok(peerId && regularId);
  const { body: person } = await request('post', '/temporary-employees')
    .send({
      name: 'Delegated temporary progress consultant',
      departmentId: floor.id,
    })
    .expect(201);
  const draft = {
    title: 'Delegated temporary progress task',
    departmentId: floor.id,
    temporaryEmployeeIds: [person.id],
  };
  const { body: unowned } = await request('post', '/tasks')
    .send(draft)
    .expect(201);
  const unownedAssignment = unowned.temporaryEmployees[0];
  assert.equal(unownedAssignment.assignedSupervisorUserId, null);
  await request(
    'post',
    `/tasks/${unowned.id}/temporary-assignments/${unownedAssignment.assignmentId}/progress`,
    owner.session,
  )
    .send({
      action: 'PROGRESS',
      note: 'A department assignment alone does not authorize progress.',
    })
    .expect(404);

  const { body: ambiguous } = await request('post', '/tasks')
    .send({
      ...draft,
      assignedEmployeeIds: [owner.leader.id, peerId, regularId],
    })
    .expect(201);
  const ambiguousAssignment = ambiguous.temporaryEmployees[0];
  assert.equal(ambiguousAssignment.assignedSupervisorUserId, null);
  const taskPath = `/tasks/${ambiguous.id}`;
  const endpoint = `${taskPath}/temporary-assignments/${ambiguousAssignment.assignmentId}/progress`;
  const update = {
    action: 'PROGRESS',
    note: 'Confirmed first milestone.',
    requestKey: randomUUID(),
  };
  for (const session of [owner.session, peer]) {
    await request('post', endpoint, session).send(update).expect(404);
    const { body } = await request('get', taskPath, session).expect(200);
    assert.deepEqual(body.temporaryEmployees, []);
  }

  const { body: delegated } = await request('patch', taskPath)
    .send({ ...draft, assignedEmployeeIds: [owner.leader.id, regularId] })
    .expect(200);
  assert.equal(
    delegated.temporaryEmployees[0].assignedSupervisorUserId,
    owner.session.id,
  );
  assert.equal(
    delegated.temporaryEmployees[0].assignedByUserId,
    adminSession.id,
  );
  assert.equal(delegated.temporaryEmployees[0].canRecordProgress, false);
  const { body: ownView } = await request(
    'get',
    taskPath,
    owner.session,
  ).expect(200);
  assert.equal(ownView.temporaryEmployees[0].canRecordProgress, true);
  await request('post', endpoint).send(update).expect(403);
  await request('post', endpoint, peer).send(update).expect(404);

  await request('post', endpoint, owner.session).send(update).expect(201);
  await request('post', endpoint, owner.session).send(update).expect(201);
  await request('post', endpoint, owner.session)
    .send({ ...update, note: 'Different payload' })
    .expect(409);

  const sendPhoto = (payload, session = owner.session, bytes = png) => {
    const send = request('post', endpoint, session);
    for (const [name, value] of Object.entries(payload))
      send.field(name, value);
    return send.attach('photo', bytes, {
      filename: 'temporary-progress.png',
      contentType: 'image/png',
    });
  };
  const workingPhoto = {
    action: 'PROGRESS',
    note: 'Photo confirms materials arrived.',
    requestKey: randomUUID(),
  };
  const reservationsBefore = drive.reserved.length;
  const uploadsBefore = drive.uploads.length;
  await sendPhoto(workingPhoto, { bearer: '' }).expect(401);
  await sendPhoto(workingPhoto, adminSession).expect(403);
  await sendPhoto(workingPhoto, peer).expect(404);
  await sendPhoto(workingPhoto, regular).expect(403);
  await sendPhoto(
    workingPhoto,
    owner.session,
    Buffer.from('invalid photo'),
  ).expect(400);
  assert.equal(drive.reserved.length, reservationsBefore);
  assert.equal(drive.uploads.length, uploadsBefore);
  await sendPhoto(workingPhoto).expect(201);
  await sendPhoto(workingPhoto).expect(201);
  await sendPhoto({
    ...workingPhoto,
    note: 'Photos still use the request key.',
  }).expect(409);
  await request('post', endpoint, owner.session).send(workingPhoto).expect(409);

  await request('post', endpoint, owner.session)
    .send({
      action: 'INCOMPLETE',
      note: 'Needs follow-up.',
      incompleteReason: 'Waiting for approval',
    })
    .expect(201);
  const donePhoto = {
    action: 'COMPLETED',
    note: 'Final evidence received.',
    requestKey: randomUUID(),
  };
  const { body: completed } = await sendPhoto(donePhoto).expect(201);
  await sendPhoto(donePhoto).expect(201);
  const newUploads = drive.uploads.slice(uploadsBefore);
  assert.equal(newUploads.length, 2);
  assert.equal(new Set(newUploads).size, 2);
  assert.deepEqual(drive.reserved.slice(reservationsBefore), newUploads);
  const completeAssignment = completed.temporaryEmployees[0];
  assert.equal(completeAssignment.status, 'COMPLETED');
  assert.equal(completeAssignment.canRecordProgress, false);
  assert.equal(completed.status, 'IN_PROGRESS');
  await request('post', endpoint, owner.session)
    .send({ action: 'PROGRESS', note: 'Cannot reopen.' })
    .expect(409);

  const downloadStart = drive.downloads.length;
  for (const session of [adminSession, owner.session]) {
    const { body } = await request(
      'get',
      `${taskPath}/updates`,
      session,
    ).expect(200);
    assert.deepEqual(
      body.items.map(
        ({
          action,
          actorId,
          previousStatus,
          newStatus,
          temporaryEmployeeId,
        }) => [action, actorId, previousStatus, newStatus, temporaryEmployeeId],
      ),
      [
        ['COMPLETED', owner.session.id, 'IN_PROGRESS', 'COMPLETED', person.id],
        [
          'INCOMPLETE',
          owner.session.id,
          'IN_PROGRESS',
          'IN_PROGRESS',
          person.id,
        ],
        ['PROGRESS', owner.session.id, 'IN_PROGRESS', 'IN_PROGRESS', person.id],
        ['PROGRESS', owner.session.id, 'IN_PROGRESS', 'IN_PROGRESS', person.id],
      ],
    );
    const [done, incomplete, working, withoutPhoto] = body.items;
    assert.deepEqual(
      body.items.map(({ hasPhoto }) => hasPhoto),
      [true, false, true, false],
    );
    assert.equal(withoutPhoto.note, update.note);
    assert.equal(incomplete.incompleteReason, 'Waiting for approval');
    for (const [entry, payload] of [
      [done, donePhoto],
      [working, workingPhoto],
    ]) {
      assert.equal(entry.note, payload.note);
      assert.equal(entry.photoDriveFileId, undefined);
      const photo = await request(
        'get',
        `${taskPath}/updates/${entry.id}/photo`,
        session,
      )
        .expect(200)
        .expect('Content-Type', 'image/png')
        .expect('Cache-Control', 'private, no-store')
        .expect('X-Content-Type-Options', 'nosniff');
      assert.deepEqual(photo.body, png);
    }
    await request(
      'get',
      `${taskPath}/updates/${withoutPhoto.id}/photo`,
      session,
    ).expect(404);
  }
  assert.deepEqual(drive.downloads.slice(downloadStart), [
    newUploads[1],
    newUploads[0],
    newUploads[1],
    newUploads[0],
  ]);

  const { body: history } = await request('get', `${taskPath}/updates`).expect(
    200,
  );
  const photoPath = `${taskPath}/updates/${history.items[0].id}/photo`;
  await request('get', photoPath, { bearer: '' }).expect(401);
  await request('get', photoPath, adminSession, otherCompany.id).expect(404);
  await request(
    'get',
    `/tasks/${unowned.id}/updates/${history.items[0].id}/photo`,
  ).expect(404);
  for (const session of [regular, peer]) {
    const { body } = await request(
      'get',
      `${taskPath}/updates`,
      session,
    ).expect(200);
    assert.ok(
      body.items.every(({ temporaryEmployeeId }) => !temporaryEmployeeId),
    );
    await request('get', photoPath, session).expect(404);
  }
  assert.equal(drive.downloads.length, downloadStart + 4);
  console.log(
    'PASS: delegated temporary progress, optional photos, scoped history and idempotent retries.',
  );
};
