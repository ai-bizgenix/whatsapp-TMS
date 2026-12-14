'use strict';

const assert = require('node:assert/strict');
const { Test } = require('@nestjs/testing');
const request = require('supertest');
const {
  AssistanceController,
} = require('../src/modules/assistance/assistance.controller.ts');
const {
  AssistanceService,
} = require('../src/modules/assistance/assistance.service.ts');

module.exports = async function verifyAssistance({
  core,
  upgraded,
  company,
  otherCompany,
  managed,
  mixed,
  direct,
  adminSession,
  supervisorSession,
  employeeSession,
  addSupervisor,
  login,
}) {
  const module = await Test.createTestingModule({
    controllers: [AssistanceController],
    providers: [
      { provide: AssistanceService, useValue: new AssistanceService(core) },
    ],
  }).compile();
  const app = module.createNestApplication();
  app.setGlobalPrefix('api');
  await app.init();
  try {
    const http = request(app.getHttpServer());
    const call = (method, path, user, companyId = company.id) =>
      http[method]('/api/assistance' + path)
        .set('Authorization', user.bearer)
        .set('X-Company-Id', companyId);
    const task = '/tasks/' + managed.id;
    const lead = await core.actor(supervisorSession.bearer);
    const employee = await core.actor(employeeSession.bearer);
    const initial = await call('get', task, employeeSession).expect(200);
    assert.deepEqual(
      initial.body.recipients.map(({ id }) => id),
      [lead.id],
    );
    assert.deepEqual(initial.body.conversations, []);

    await addSupervisor();
    const anotherLead = await login('assistance-supervisor@tms.invalid');
    const peerLead = await core.actor(anotherLead.bearer);
    assert.deepEqual(
      (
        await call('get', task, employeeSession).expect(200)
      ).body.recipients.map(({ id }) => id),
      [lead.id],
    );
    await call('post', task, employeeSession)
      .send({ message: 'Wrong supervisor', recipientId: peerLead.id })
      .expect(403);
    await call('get', task, anotherLead).expect(404);
    await call('post', task, supervisorSession)
      .send({ message: 'Managed task is not assigned to me.' })
      .expect(404);
    const competingRequests = await Promise.all(
      Array.from({ length: 2 }, () =>
        call('post', task, employeeSession).send({
          message: 'Could you clarify the stock count?',
        }),
      ),
    );
    assert.deepEqual(
      competingRequests.map(({ status }) => status).sort(),
      [201, 409],
    );
    const opened = competingRequests.find(({ status }) => status === 201).body;
    const inbound = '/' + opened.id;
    await call('post', task, employeeSession)
      .send({ message: 'Duplicate', recipientId: lead.id })
      .expect(409);
    assert.equal(opened.companyId, company.id);

    const requests = await call('get', '', supervisorSession).expect(200);
    assert.equal(
      requests.body.items[0].initialMessage,
      'Could you clarify the stock count?',
    );
    assert.equal(requests.body.items[0].taskId, managed.id);
    assert.equal(requests.body.items[0].sent, false);
    const leadNotifications = (
      await call('get', '/notifications', supervisorSession).expect(200)
    ).body;
    assert.equal(leadNotifications.unread, 1);
    assert.equal(leadNotifications.previews[0].conversationId, opened.id);
    assert.equal(leadNotifications.previews[0].sender, employee.display_name);
    assert.equal(leadNotifications.previews[0].taskTitle, managed.title);
    assert.equal(
      leadNotifications.previews[0].preview,
      'Could you clarify the stock count?',
    );
    assert.equal(
      (await call('get', '/notifications', anotherLead).expect(200)).body
        .unread,
      0,
    );
    const employeeInbox = (await call('get', '', employeeSession).expect(200))
      .body;
    assert.deepEqual(
      employeeInbox.items.map(({ id, sent }) => [id, sent]),
      [[opened.id, true]],
    );
    assert.equal(
      (await call('get', '/notifications', employeeSession).expect(200)).body
        .unread,
      0,
    );
    const usedOptions = (await call('get', task, employeeSession).expect(200))
      .body;
    assert.deepEqual(usedOptions.recipients, []);
    assert.equal(usedOptions.conversations[0].id, opened.id);

    await call('get', inbound, anotherLead).expect(404);
    await call('post', inbound + '/messages', anotherLead)
      .send({ message: 'Unauthorized' })
      .expect(404);
    await call('get', inbound, supervisorSession, otherCompany.id).expect(403);
    await call('get', inbound, adminSession).expect(404);

    const requestDetail = (
      await call('get', inbound, supervisorSession).expect(200)
    ).body;
    await call('patch', inbound + '/read', anotherLead)
      .send({ messageId: requestDetail.messages[0].id })
      .expect(404);
    await call('patch', inbound + '/read', supervisorSession)
      .send({ messageId: requestDetail.messages[0].id })
      .expect(204);
    assert.equal(
      (await call('get', '/notifications', supervisorSession).expect(200)).body
        .unread,
      0,
    );
    assert.equal(requestDetail.replied, false);
    assert.equal(requestDetail.companyName, company.name);
    assert.equal(requestDetail.departmentName, 'Inside');
    assert.equal(requestDetail.subcategoryName, null);
    assert.equal(requestDetail.messages[0].fromRequester, true);
    await call('post', inbound + '/messages', employeeSession)
      .send({ message: 'Requester cannot reply.' })
      .expect(403);
    const competingReplies = await Promise.all(
      Array.from({ length: 2 }, () =>
        call('post', inbound + '/messages', supervisorSession).send({
          message: 'Count the sealed boxes.',
        }),
      ),
    );
    assert.deepEqual(
      competingReplies.map(({ status }) => status).sort(),
      [201, 409],
    );
    const employeeDetail = (
      await call('get', inbound, employeeSession).expect(200)
    ).body;
    assert.deepEqual(
      employeeDetail.messages.map(({ content }) => content),
      ['Could you clarify the stock count?', 'Count the sealed boxes.'],
    );

    const [anotherAdmin] = await upgraded.query(
      `INSERT INTO public.users (email, display_name, password_hash, role)
      SELECT 'assistance-admin@tms.invalid', 'Assistance Admin', password_hash, 'ADMIN' FROM public.users WHERE id = $1 RETURNING id`,
      [adminSession.id],
    );
    await upgraded.query(
      "INSERT INTO public.company_memberships (company_id, user_id, role) VALUES ($1, $2, 'ADMIN')",
      [company.id, anotherAdmin.id],
    );
    const secondAdmin = await login('assistance-admin@tms.invalid');
    const supervisorTask = '/tasks/' + direct.id;
    await call('post', supervisorTask, supervisorSession)
      .send({ message: 'Wrong admin', recipientId: anotherAdmin.id })
      .expect(403);
    const employeeNotice = (
      await call('get', '/notifications', employeeSession).expect(200)
    ).body;
    assert.equal(employeeNotice.unread, 1);
    assert.equal(employeeNotice.previews[0].conversationId, opened.id);
    assert.equal(employeeDetail.replied, true);
    assert.equal(employeeDetail.messages[1].fromRequester, false);
    await call('patch', inbound + '/read', employeeSession)
      .send({ messageId: employeeDetail.messages[1].id })
      .expect(204);
    const supervisorOptions = (
      await call('get', supervisorTask, supervisorSession).expect(200)
    ).body;
    assert.deepEqual(
      supervisorOptions.recipients.map(({ id }) => id),
      [adminSession.id],
    );
    const { body: sent } = await call('post', supervisorTask, supervisorSession)
      .send({ message: 'Please confirm the company counting rule.' })
      .expect(201);
    const outbound = '/' + sent.id;
    const adminInbox = (await call('get', '', adminSession).expect(200)).body
      .items;
    assert.equal(adminInbox[0].requesterName, lead.display_name);
    assert.equal(adminInbox[0].id, sent.id);
    assert.equal(
      (await call('get', '/notifications', adminSession).expect(200)).body
        .unread,
      1,
    );
    const adminDetail = (await call('get', outbound, adminSession).expect(200))
      .body;
    await call('patch', outbound + '/read', adminSession)
      .send({ messageId: adminDetail.messages[0].id })
      .expect(204);
    await call('post', outbound + '/messages', adminSession)
      .send({ message: 'Use the sealed-box count.' })
      .expect(201);
    const leadDetail = (
      await call('get', outbound, supervisorSession).expect(200)
    ).body;
    assert.equal(leadDetail.sent, true);
    assert.equal(leadDetail.messages[1].content, 'Use the sealed-box count.');
    await call('post', outbound + '/messages', adminSession)
      .send({ message: 'Second reply is blocked.' })
      .expect(409);
    await call('patch', outbound + '/read', supervisorSession)
      .send({ messageId: leadDetail.messages[1].id })
      .expect(204);
    const afterRead = (
      await call('get', '/notifications', supervisorSession).expect(200)
    ).body;
    assert.equal(afterRead.unread, 0);
    await call('get', outbound, secondAdmin).expect(404);

    const directTask = '/tasks/' + mixed.id;
    const directOptions = (
      await call('get', directTask, employeeSession).expect(200)
    ).body;
    assert.deepEqual(
      directOptions.recipients.map(({ id }) => id),
      [adminSession.id],
    );
    await call('post', directTask, employeeSession)
      .send({ message: 'Wrong Admin', recipientId: anotherAdmin.id })
      .expect(403);
    const { body: adminRequest } = await call(
      'post',
      directTask,
      employeeSession,
    )
      .send({ message: 'Direct assignment question' })
      .expect(201);
    await call('get', '/' + adminRequest.id, secondAdmin).expect(404);
    await call('post', '/' + adminRequest.id + '/messages', adminSession)
      .send({ message: 'Direct assignment answer' })
      .expect(201);
    assert.equal(
      (await call('get', '/' + adminRequest.id, employeeSession).expect(200))
        .body.messages[1].content,
      'Direct assignment answer',
    );
    assert.equal(
      (await call('get', '/notifications', adminSession).expect(200)).body
        .unread,
      1,
    );
    console.log(
      'PASS: Assistance uses the actual assigner, enforces one request and one reply under concurrency, and scopes inboxes and notifications to participants.',
    );
  } finally {
    await app.close();
  }
};
