import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { createECDH } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// Run against an isolated production build with a loopback-only upstream.
const upstream = new URL(process.env.TMS_BROWSER_ORIGIN);
assert.match(upstream.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const user = { id:'fixture-employee', name:'PWA fixture', email:'device@example.invalid', roles:['EMPLOYEE'] };
const publicKey = createECDH('prime256v1').generateKeys().toString('base64url');
const deviceEndpoint = 'https://fcm.googleapis.com/fcm/send/fixture';
const actions = [];
// Closing this loopback proxy disconnects both the page and its independent worker.
const proxy = createServer(async (incoming, outgoing) => {
  if (incoming.url.startsWith('/api/')) {
    if (incoming.headers.authorization !== 'Bearer mock-device') {
      outgoing.writeHead(401).end();
      return;
    }
    let result = {};
    if (incoming.url === '/api/auth/session') result = user;
    if (incoming.url === '/api/push/status') result = {publicKey, subscribed:false};
    if (['/api/push/subscribe','/api/push/unsubscribe'].includes(incoming.url)) {
      let body = '';
      for await (const part of incoming) body += part;
      actions.push([incoming.url, JSON.parse(body).endpoint]);
      outgoing.writeHead(204).end();
      return;
    }
    outgoing.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(result));
    return;
  }
  const forwarded = request({ hostname: upstream.hostname, port: upstream.port,
    path: incoming.url, method: incoming.method, headers: incoming.headers }, response => {
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  forwarded.on('error', () => outgoing.destroy());
  incoming.pipe(forwarded);
});
proxy.listen(0, '127.0.0.1');
await once(proxy, 'listening');
const origin = 'http://127.0.0.1:' + proxy.address().port;
const profile = await mkdtemp(join(tmpdir(), 'tms-pwa-'));
const browser = spawn(process.env.TMS_BROWSER_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless=new', '--disable-background-networking', '--disable-gpu', '--disable-extensions',
  '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let socket;
try {
  let targets;
  for (let attempt = 0; attempt < 80 && !targets; attempt++) {
    try {
      const port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
      targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    } catch { await sleep(250); }
  }
  assert.ok(targets, 'Browser debugging port unavailable.');
  socket = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map();
  let sequence = 0;
  let registrationId;
  const backgroundEvents = [];
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.method === 'BackgroundService.backgroundServiceEventReceived') {
      backgroundEvents.push(message.params.backgroundServiceEvent);
    }
    if (message.method === 'ServiceWorker.workerRegistrationUpdated') {
      const registration = message.params.registrations.find(r => r.scopeURL === origin + '/' && !r.isDeleted);
      if (registration) registrationId = registration.registrationId;
    }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(Error(message.error.message));
    else request.resolve(message.result);
  };
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(method + ' timed out')); }, 15000);
    pending.set(id, {resolve, reject, timer});
    socket.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async expression => {
    const value = await command('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true});
    if (value.exceptionDetails) throw Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
    return value.result.value;
  };
  async function until(expression) {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (typeof expression === 'function' ? expression() : await evaluate(expression)) return;
      await sleep(250);
    }
    assert.fail(expression + ' ' + JSON.stringify(backgroundEvents));
  }
  await command('Page.enable');
  await command('ServiceWorker.enable');
  for (const service of ['pushMessaging', 'notifications']) {
    await command('BackgroundService.startObserving', {service});
    await command('BackgroundService.setRecording', {service, shouldRecord:true});
  }
  await command('Browser.grantPermissions', {origin,permissions:['notifications']});
  await command('Page.navigate', {url:origin + '/auth/login'});
  await until("!!document.querySelector('link[rel=manifest]') && !!navigator.serviceWorker.controller");
  const manifest = await evaluate("fetch(document.querySelector('link[rel=manifest]').href).then(r => r.json())");
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) {
    const dimensions = await evaluate(`(async () => {
      const response = await fetch(${JSON.stringify(icon.src)});
      const bitmap = await createImageBitmap(await response.blob());
      return bitmap.width + 'x' + bitmap.height;
    })()`);
    assert.equal(dimensions, icon.sizes);
  }
  assert.ok(registrationId);
  await until("navigator.serviceWorker.ready.then(r => r.active?.state === 'activated' && navigator.serviceWorker.controller?.state === 'activated')");
  await command('ServiceWorker.deliverPushMessage', {origin, registrationId, data:'{}'});
  // getNotifications() lists alerts still present. Edge can remove one after displaying it.
  const workerEvents = name => backgroundEvents.filter(event => event.origin === origin + '/' &&
    event.serviceWorkerRegistrationId === registrationId && event.eventName === name);
  await until(() => workerEvents('Push event completed').some(event =>
    event.eventMetadata.some(({key, value}) => key === 'Status' && value === 'Success')) &&
    workerEvents('Notification displayed').length > 0);
  const displayed = workerEvents('Notification displayed');
  assert.equal(displayed.length, 1);
  assert.equal(displayed[0].instanceId, 'tms-task-updates');
  const copy = Object.fromEntries(displayed[0].eventMetadata.map(({key, value}) => [key, value]));
  assert.equal(copy.Title, 'TMS');
  assert.equal(copy.Body, 'Open TMS to check your task updates.');
  // Exercise the real settings UI with a synthetic browser subscription and authenticated API fixture.
  await command('Page.addScriptToEvaluateOnNewDocument', {source:`
    localStorage.setItem('ems-session-v2', JSON.stringify(${JSON.stringify({revision:'fixture',token:'mock-device',user})}));
    let device;
    PushManager.prototype.getSubscription = async () => device;
    PushManager.prototype.subscribe = async options => {
      if (!options.userVisibleOnly || options.applicationServerKey.length !== 65) throw Error('Invalid enrollment');
      device = { endpoint:${JSON.stringify(deviceEndpoint)}, toJSON() { return { endpoint:this.endpoint, keys:{} }; },
        async unsubscribe() { device = null; return true; } };
      return device;
    };
  `});
  await command('Page.navigate', {url:origin + '/my-account'});
  const button = label => `Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('${label}'))`;
  await until(`!!(${button('Enable on this device')})`);
  await evaluate(`${button('Enable on this device')}.click()`);
  await until(`!!(${button('Disable on this device')})`);
  await evaluate(`${button('Disable on this device')}.click()`);
  await until(`!!(${button('Enable on this device')})`);
  assert.deepEqual(actions, [['/api/push/subscribe',deviceEndpoint],['/api/push/unsubscribe',deviceEndpoint]]);
  assert.deepEqual(await evaluate('caches.keys()'), []);
  proxy.close();
  proxy.closeAllConnections();
  await command('Page.navigate', {url:origin + '/tasks'});
  await until("document.body?.textContent.includes('You are offline')");
  assert.deepEqual(await evaluate('caches.keys()'), []);
  console.log('PASS: worker registration, manifest and icons, synthetic desktop push, authenticated device controls and private offline fallback.');
} finally {
  if (proxy.listening) proxy.close();
  proxy.closeAllConnections();
  socket?.close();
  browser.kill();
}
