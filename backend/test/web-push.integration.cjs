'use strict';

// Only called from the isolated loopback database fixture. Replace the sender before starting a worker.
const assert = require('node:assert/strict');
const { randomBytes, createECDH } = require('node:crypto');
const webPush = require('web-push');
const { PushController } = require('../src/modules/push/push.controller.ts');
const { PushWorker } = require('../src/modules/push/push-worker.ts');
const { CreateWebPush1795055400056 } = require('../src/database/migration/1795055400056-CreateWebPush.ts');

module.exports = async function verifyWebPush({ core, call, storeLeads, adminSession, company, floor, upgraded }) {
  const vapid = webPush.generateVAPIDKeys();
  const config = { ...vapid, subject: 'mailto:fixture@example.invalid' };
  process.env.WEB_PUSH_PUBLIC_KEY = config.publicKey;
  process.env.WEB_PUSH_PRIVATE_KEY = config.privateKey;
  process.env.WEB_PUSH_SUBJECT = config.subject;
  const api = new PushController(core);
  const worker = new PushWorker(core);
  const email = 'push-employee@fixture.invalid';
  const password = randomBytes(20).toString('hex');
  const { body: employee } = await call('post', '/employees', adminSession, company.id)
    .send({ name: 'Push employee', roles: ['EMPLOYEE'], loginEnabled: true, loginEmail: email,
      password, organizationDepartmentIds: [floor.id] }).expect(201);
  await assert.rejects(core.login(email, 'wrong-password'), { status: 401 });
  const login = await core.login(email, password);
  const authorization = 'Bearer ' + login.data.access_token;
  const other = 'Bearer ' + storeLeads[1].session.bearer;
  const pair = createECDH('prime256v1');
  const keys = { p256dh: pair.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') };
  const devices = ['first','second','expired','rate-limited','timeout','removed'].map(name => ({
    endpoint: 'https://fcm.googleapis.com/fcm/send/' + name, keys,
  }));
  const calls = [];
  const original = webPush.sendNotification;
  webPush.sendNotification = async ({endpoint}, payload) => {
    assert.equal(payload, '{}');
    calls.push(endpoint);
    if (endpoint === devices[2].endpoint) throw Object.assign(new Error(), {statusCode:410});
    if (endpoint === devices[3].endpoint && calls.filter(value => value === endpoint).length === 1)
      throw Object.assign(new Error(), {statusCode:429});
    if (endpoint === devices[4].endpoint) throw Object.assign(new Error('Response lost'), {code:'ETIMEDOUT'});
  };
  try {
    await assert.rejects(api.status('', {}), {status:401});
    for (const device of devices) await api.subscribe(authorization, device);
    await api.subscribe(authorization, devices[0]);
    await assert.rejects(api.subscribe(other, devices[0]), {status:409});
    await api.unsubscribe(other, devices[0]);
    await api.unsubscribe(authorization, devices[5]);
    const migration = new CreateWebPush1795055400056();
    await assert.rejects(upgraded.transaction(manager => migration.down(manager.queryRunner)), /subscriptions exist/);
    await call('post','/tasks',adminSession,company.id).send({
      title:'Push fixture', assignedEmployeeIds:[employee.id], departmentId:floor.id,
    }).expect(201);
    await Promise.all([worker.run(config), worker.run(config)]);
    assert.deepEqual(calls.slice().sort(),devices.slice(0,5).map(d => d.endpoint).sort());
    assert.equal((await api.status(authorization,devices[2])).subscribed,false);
    await upgraded.query('UPDATE public.web_push_deliveries SET next_attempt=now() WHERE next_attempt IS NOT NULL');
    await worker.run(config);
    assert.equal(calls.length,6);
    assert.equal(calls[5],devices[3].endpoint);
    const [ambiguous] = await upgraded.query(`SELECT q.attempts, q.next_attempt FROM public.web_push_deliveries q
      JOIN public.web_push_devices d ON d.id=q.device_id WHERE d.endpoint=$1`, [devices[4].endpoint]);
    assert.deepEqual(ambiguous, {attempts:1, next_attempt:null});
    await core.logout(authorization);
    await worker.run(config);
    const [remaining] = await upgraded.query('SELECT count(*)::int AS count FROM public.web_push_devices');
    assert.equal(remaining.count,0);
    const [ledger] = await upgraded.query('SELECT count(*)::int AS count FROM public.web_push_deliveries');
    assert.equal(ledger.count, 0);
    const storage = () => upgraded.query(`SELECT to_regclass('public.web_push_devices') IS NOT NULL AS devices,
      to_regclass('public.web_push_deliveries') IS NOT NULL AS deliveries`);
    await upgraded.transaction(manager => migration.down(manager.queryRunner));
    assert.deepEqual(await storage(), [{devices:false, deliveries:false}]);
    await upgraded.transaction(manager => migration.up(manager.queryRunner));
    assert.deepEqual(await storage(), [{devices:true, deliveries:true}]);
    console.log('PASS: timeout stays terminal, logout cascades to claims, populated rollback refuses, empty down/up succeeds.');
    console.log('PASS: push ownership, multiple devices, unsubscribe, concurrent claims, expiry, retry and logout.');
  } finally { webPush.sendNotification = original; }
};
