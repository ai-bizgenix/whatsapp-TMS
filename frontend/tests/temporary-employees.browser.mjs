import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// Run against an isolated Next.js frontend. Every browser API response is synthetic.
const origin = new URL(process.env.TMS_BROWSER_ORIGIN || 'http://127.0.0.1:3010').origin;
assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
const id = (number) => '40000000-0000-4000-8000-' + String(number).padStart(12, '0');
const company = { id: id(1), name: 'Preview Workspace', status: 'active', description: '', departments: [] };
const dispatch = { id: id(2), name: 'Dispatch', active: true };
const accounts = { id: id(3), name: 'Accounts', active: true };
const worker = { id: id(4), name: 'Regular Worker', active: true, roles: ['EMPLOYEE'], companyId: company.id };
const user = (number, name, role) => ({
  id: id(number), name, email: `fixture-${number}@example.test`, roles: [role],
  ...(role === 'ADMIN' ? {} : {
    companyId: company.id, companyName: company.name,
    memberships: [{ companyId: company.id, companyName: company.name, employeeId: id(number) }],
  }),
});
const users = {
  admin: user(6, 'Preview Admin', 'ADMIN'),
  supervisor: user(7, 'Dispatch Supervisor', 'SUPERVISOR'),
  peer: user(8, 'Second Dispatch Supervisor', 'SUPERVISOR'),
  multi: user(9, 'Multi-department Supervisor', 'SUPERVISOR'),
  employee: user(4, worker.name, 'EMPLOYEE'),
};
const archived = { id: id(10), name: 'Historical Consultant', companyId: company.id, departmentId: dispatch.id, isActive: false };
const managed = { id: id(13), name: 'Seasonal Courier', companyId: company.id, departmentId: dispatch.id, isActive: true };
const people = [
  { id: id(11), name: 'Shared Consultant', companyId: company.id, departmentId: dispatch.id, isActive: true },
  { id: id(12), name: 'Accounts Consultant', companyId: company.id, departmentId: accounts.id, isActive: true },
  archived,
  managed,
];
const task = {
  id: id(20), title: 'Review dispatch documents', description: 'Check the packing records before closing.',
  departmentName: dispatch.name, departmentId: dispatch.id, companyId: company.id, companyName: company.name,
  referenceId: 'TSK-PREVIEW', shopId: null, type: 'SIMPLE', status: 'IN_PROGRESS',
  dueDate: '2031-01-01T20:30:00.000Z', assignedByName: users.admin.name,
  assignedEmployeeIds: [worker.id], assignedEmployees: [worker],
  temporaryEmployeeIds: [archived.id],
  temporaryEmployees: [{ id: archived.id, name: archived.name, active: false, assignmentId: id(21), assignmentType: 'TEMPORARY',
    status: 'IN_PROGRESS', assignedSupervisorName: users.supervisor.name, canRecordProgress: false }],
  canManage: true,
};
const managedAssignmentId = id(23);
const managedTask = { ...task, id: id(22), referenceId: 'TSK-MANAGE', title: 'Check courier manifests',
  temporaryEmployeeIds: [managed.id], assignedEmployeeIds: [], assignedEmployees: [] };
const progressEvents = [{
  id: id(24), assignmentId: managedAssignmentId, action: 'PROGRESS', note: 'Courier verified the first delivery.',
  incompleteReason: null, recordedAt: '2031-01-01T12:00:00.000Z', actorName: users.supervisor.name,
  previousStatus: 'IN_PROGRESS', newStatus: 'IN_PROGRESS',
}];
const requests = [];
const blocked = [];
let directoryFailure = true;
let createFailure = true;
let archiveCheckFailure = true;

function record(person) {
  return {
    ...person, companyName: company.name, departmentName: person.departmentId === dispatch.id ? dispatch.name : accounts.name,
    createdAt: '2031-01-01T09:00:00.000Z', creatorName: users.supervisor.name,
  };
}

function datedPage(items, query) {
  const perPage = Number(query.perPage ?? 25);
  const page = Math.min(Number(query.page ?? 1), Math.max(1, Math.ceil(items.length / perPage)));
  return { items: items.slice((page - 1) * perPage, page * perPage), page, perPage, total: items.length, hasMore: page * perPage < items.length };
}

function fixture(request, url) {
  const route = url.pathname.slice('/api'.length);
  const method = request.method;
  const query = Object.fromEntries(url.searchParams);
  const headers = new Headers(request.headers);
  const role = headers.get('authorization')?.replace('Bearer preview-', '') || 'admin';
  const companyId = headers.get('x-company-id');
  const body = request.postData ? JSON.parse(request.postData) : undefined;
  requests.push({ route, method, role, companyId, query, body });
  const departments = ['admin', 'multi'].includes(role) ? [dispatch, accounts] : [dispatch];
  const directoryAuthorized = (person) => companyId === company.id && role !== 'employee' &&
    departments.some(({ id }) => id === person.departmentId);
  if (route === '/auth/session') return [200, users[role]];
  if (route === '/companies') return [200, [company]];
  if (route.endsWith('/organization')) return [200, {
    allowsSubcategories: false, subcategories: [], uncategorizedDepartments: departments,
  }];
  if (route === '/employees' || route === '/tasks/assignees') return [200, [worker]];
  if (route === '/temporary-employees') {
    const authorized = (departmentId) => departments.some(({ id }) => id === departmentId);
    if (companyId !== company.id || role === 'employee') return [403, { message: 'Directory access denied.' }];
    if (method === 'GET') {
      if (role === 'supervisor' && directoryFailure) {
        return [503, { message: 'Directory temporarily unavailable.' }];
      }
      const visible = people.filter(({ departmentId, isActive }) =>
        (query.status === 'all' || isActive === (query.status !== 'archived')) && authorized(departmentId) &&
        (!query.departmentId || query.departmentId === departmentId)).map(record);
      return [200, query.page ? datedPage(visible, query) : visible];
    }
    const departmentId = body.departmentId ?? (departments.length === 1 ? departments[0].id : undefined);
    if (!authorized(departmentId) || typeof body.name !== 'string' || !body.name.trim()) {
      return [400, { message: 'Choose a department and enter a name.' }];
    }
    if (role === 'supervisor' && createFailure) {
      createFailure = false;
      return [400, { message: 'Directory rejected that entry. Please retry.' }];
    }
    const person = { id: id(30 + people.length), name: body.name.trim(), companyId, departmentId, isActive: true };
    people.push(person);
    return [201, person];
  }
  const directoryRecord = /^\/temporary-employees\/([^/]+)(?:\/(archive|restore|tasks))?(?:\/([^/]+)\/progress)?$/.exec(route);
  if (directoryRecord) {
    const [, employeeId, operation, taskId] = directoryRecord;
    const person = people.find(({ id }) => id === employeeId);
    if (!person || !directoryAuthorized(person)) return [404, { message: 'Temporary employee not found.' }];
    if (method === 'PATCH') {
      if (operation === 'archive') person.isActive = false;
      else if (operation === 'restore') person.isActive = true;
      else person.name = body.name;
      return [200, record(person)];
    }
    if (operation !== 'tasks') return [200, record(person)];
    const isManaged = person.id === managed.id;
    const canRead = isManaged && ['admin', 'supervisor'].includes(role);
    if (taskId) {
      if (!canRead || taskId !== managedTask.id) return [404, { message: 'Task not found.' }];
      return [200, datedPage(progressEvents, query)];
    }
    if (isManaged && query.perPage === '1' && archiveCheckFailure) return [503, { message: 'Task check temporarily unavailable.' }];
    const currentIncomplete = isManaged && managedTask.status === 'IN_PROGRESS' ? 1 : 0;
    const currentTask = { ...managedTask, temporaryEmployeeAssignments: [{
      id: managedAssignmentId, assignmentType: 'TEMPORARY', assignedByUserId: users.supervisor.id,
      assignedByName: users.supervisor.name, assignedSupervisorName: users.supervisor.name,
      assignedAt: '2031-01-01T09:00:00.000Z', unassignedAt: null,
      status: managedTask.status, latestProgress: progressEvents[0],
    }] };
    return [200, { ...datedPage(canRead ? [currentTask] : [], query), summary: {
      totalTasks: canRead ? 1 : 0, completedTasks: canRead && !currentIncomplete ? 1 : 0,
      inProgressTasks: canRead ? currentIncomplete : 0, remainingTasks: canRead ? currentIncomplete : 0,
      activeTasks: canRead ? 1 : 0, historicalTasks: 0, incompleteActiveTasks: currentIncomplete,
    } }];
  }
  if (route === '/tasks/daily-update') return [200, {
    localDate: '2031-01-02', nextRolloverAt: '2031-01-02T18:30:00.000Z', status: 'NOT_SUBMITTED',
    eligibleTaskCount: 0, updatedTaskCount: 0, pendingTaskCount: 0, canSubmit: false, receipt: null, latestUpdates: [],
  }];
  if (route === '/tasks/hierarchy') return [200, { items: [], retainedTasks: [], report: null }];
  if (route === '/tasks/report-people') return [200, []];
  const showManagedTask = () => ({ ...managedTask, temporaryEmployees: [{
    id: managed.id, name: managed.name, active: managed.isActive, assignmentId: managedAssignmentId,
    assignmentType: 'TEMPORARY', status: managedTask.status, assignedSupervisorName: users.supervisor.name,
    canRecordProgress: role === 'supervisor' && managedTask.status === 'IN_PROGRESS',
  }] });
  if (route === `/tasks/${managedTask.id}/temporary-assignments/${managedAssignmentId}/progress`) {
    if (role !== 'supervisor' || method !== 'POST') return [403, { message: 'Only the assigned Supervisor can record progress.' }];
    if (!body.note?.trim()) return [400, { message: 'Enter a progress note.' }];
    const previousStatus = managedTask.status;
    if (body.action === 'COMPLETED') managedTask.status = 'COMPLETED';
    progressEvents.unshift({ id: id(40 + progressEvents.length), assignmentId: managedAssignmentId, action: body.action,
      note: body.note, incompleteReason: body.incompleteReason ?? null, recordedAt: '2031-01-01T13:00:00.000Z',
      actorName: users.supervisor.name, previousStatus, newStatus: managedTask.status });
    return [201, showManagedTask()];
  }
  if (route === '/tasks/' + managedTask.id) {
    if (!['admin', 'supervisor'].includes(role)) return [404, { message: 'Task not found.' }];
    return [200, showManagedTask()];
  }
  if (route === `/tasks/${managedTask.id}/updates`) return [200, datedPage(progressEvents.map((event) => ({
    ...event, assignmentType: 'TEMPORARY', employeeName: managed.name, departmentName: dispatch.name, hasPhoto: false,
  })), query)];
  if (route.endsWith('/updates') || route.endsWith('/assignment-history')) {
    return [200, { items: [], page: 1, perPage: 25, total: 0, hasMore: false }];
  }
  const visibleTask = role === 'employee'
    ? Object.fromEntries(Object.entries(task).filter(([key]) => !key.startsWith('temporaryEmployee')))
    : task;
  if (route === '/tasks') {
    if (method === 'POST') return [201, { ...task, ...body }];
    const tasks = role === 'supervisor' ? [visibleTask, showManagedTask()] : [visibleTask];
    const matching = tasks.filter((item) =>
      (!query.assignee || item.assignedEmployeeIds.includes(query.assignee)) &&
      (!query.temporaryEmployeeId || item.temporaryEmployeeIds?.includes(query.temporaryEmployeeId)));
    return [200, query.page ? datedPage(matching, query) : matching];
  }
  if (route === '/tasks/' + task.id) return [200, visibleTask];
  if (route.includes('/whatsapp')) return [500, { message: 'Unexpected WhatsApp call.' }];
  return [200, { unread: 0, previews: [] }];
}

const profile = await mkdtemp(join(process.env.TMS_BROWSER_ARTIFACT_DIR || tmpdir(), 'tms-temporary-browser-'));
const browser = spawn(process.env.TMS_BROWSER_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless=new', '--disable-gpu', '--disable-software-rasterizer', '--disable-gpu-compositing',
  '--disable-background-networking', '--disable-component-update', '--disable-extensions',
  '--no-first-run', '--no-default-browser-check', '--no-proxy-server', '--disable-sync', '--disable-default-apps',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let diagnostics = '';
let socket;
browser.stderr.on('data', (chunk) => { diagnostics += chunk; });
browser.on('error', (error) => { diagnostics += error.message; });

try {
  let tab;
  for (let attempt = 0; attempt < 40 && !tab && browser.exitCode === null; attempt++) {
    try {
      const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
      const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      tab = tabs.find(({ type }) => type === 'page');
    } catch { await sleep(250); }
  }
  assert.ok(tab, diagnostics);
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  const errors = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  socket.addEventListener('close', () => {
    for (const { reject } of pending.values()) reject(new Error('Browser connection closed.'));
  });
  socket.addEventListener('message', async ({ data }) => {
    const { id, error, result, method, params } = JSON.parse(data);
    if (id) {
      const call = pending.get(id);
      pending.delete(id);
      if (error) call?.reject(new Error(error.message));
      else call?.resolve(result);
      return;
    }
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.text);
    if (method !== 'Fetch.requestPaused') return;
    const { requestId, request } = params;
    const url = new URL(request.url);
    try {
      if (url.origin !== origin) {
        blocked.push(url.host);
        await send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      } else if (!url.pathname.startsWith('/api/')) {
        await send('Fetch.continueRequest', { requestId });
      } else {
        const [responseCode, body] = fixture(request, url);
        await send('Fetch.fulfillRequest', {
          requestId, responseCode, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
          body: Buffer.from(JSON.stringify(body)).toString('base64'),
        });
      }
    } catch (failure) {
      if (!/Invalid InterceptionId|Invalid Interception|Target closed/i.test(failure.message)) errors.push(failure.message);
    }
  });

  async function evaluate(expression) {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true });
    assert.ok(!response.exceptionDetails, response.exceptionDetails?.exception?.description);
    return response.result.value;
  }
  async function wait(expression) {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (await evaluate(expression).catch(() => false)) return;
      await sleep(200);
    }
    console.error(await evaluate('document.body.innerText.slice(0, 2000)').catch(() => 'Browser unavailable'));
    throw new Error(`Timed out waiting for ${expression}`);
  }
  const button = (text, scope = 'document') => `([...${scope}.querySelectorAll('button')].find((node) =>
    node.textContent.trim().replace(/^\\+\\s*/, '') === ${JSON.stringify(text)} || node.title === ${JSON.stringify(text)}))`;
  const text = (value) => `document.body.innerText.includes(${JSON.stringify(value)})`;
  const click = (target) => evaluate(`${target}.click()`);
  const labelledButton = (label) => `document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(label))} + ']')`;
  const checkbox = (name) => `([...document.querySelectorAll('input[type="checkbox"]')].find((node) =>
    node.labels[0]?.textContent.includes(${JSON.stringify(name)})))`;
  const dialog = `document.querySelector('dialog[open]')`;
  const choose = (select, value) => evaluate(`(() => { const node = ${select};
    if (!node || ![...node.options].some((option) => option.value === ${JSON.stringify(value)})) return false;
    node.value = ${JSON.stringify(value)};
    node.dispatchEvent(new Event('change', { bubbles: true })); return true;
  })()`).then((changed) => assert.ok(changed, `Missing department ${value}`));
  const type = (target, value) => evaluate(`(() => { const node = ${target};
    const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, ${JSON.stringify(value)});
    node.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const screenshot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(profile, name + '.png'), Buffer.from(data, 'base64'));
  };
  const viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: width < 600,
  });
  const navigate = (path) => send('Page.navigate', { url: origin + path });
  const changeUser = async (role) => evaluate(`sessionStorage.setItem('temporary-preview-role', ${JSON.stringify(role)})`);
  const openButton = button('Add Temporary Employee');
  const open = async () => { await wait(`Boolean(${openButton}) && !${openButton}.disabled`); await click(openButton); await wait(`Boolean(${dialog})`); };
  const nameInput = `(${dialog}).querySelector('input')`;
  const submit = button('Add employee', `(${dialog})`);
  const adminTaskDepartment = `([...document.querySelectorAll('main select')].find((node) => node.labels[0]?.textContent.trim().startsWith('Task department')))`;
  const supervisorTaskDepartment = `document.querySelector('form section[aria-label="Task details"] select[aria-label="Department"]')`;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const role = sessionStorage.getItem('temporary-preview-role') || 'admin';
    localStorage.setItem('ems-session-v2', JSON.stringify({ revision: role, token: 'preview-' + role, user: ${JSON.stringify(users)}[role] }));
    Object.defineProperty(navigator, 'clipboard', { value: { async writeText(text) {
      if (window.rejectPreviewClipboard) throw new DOMException('Clipboard denied by fixture.', 'NotAllowedError');
      window.previewClipboardText = text;
    } } });
  ` });

  await viewport(1280, 850);
  await navigate('/tasks/new');
  await wait(`Boolean(${adminTaskDepartment})`);
  await wait(`Boolean(${checkbox(worker.name)})`);
  await click(checkbox(worker.name));
  assert.equal(await evaluate(`(${adminTaskDepartment}).value`), '', 'The legacy worker record does not supply a department ID');
  await open();
  await choose(`(${dialog}).querySelector('select')`, dispatch.id);
  const initialPosts = requests.filter(({ route, method }) => route === '/temporary-employees' && method === 'POST').length;
  await type(nameInput, '   ');
  await click(submit);
  assert.equal(requests.filter(({ route, method }) => route === '/temporary-employees' && method === 'POST').length, initialPosts);
  await type(nameInput, '  Shared Consultant  ');
  await screenshot('desktop-add-temporary-employee');
  await click(submit);
  await wait(`!(${dialog})`);
  assert.deepEqual(requests.find(({ route, method }) => route === '/temporary-employees' && method === 'POST').body,
    { name: 'Shared Consultant', departmentId: dispatch.id });
  await choose(adminTaskDepartment, dispatch.id);
  await wait(`[...document.querySelectorAll('input[type="checkbox"]')].filter((node) => node.labels[0]?.textContent.includes('Shared Consultant')).length === 2`);
  assert.equal(await evaluate(`${checkbox(worker.name)}.checked`), true);

  await changeUser('supervisor');
  await viewport(375, 812);
  await navigate('/tasks/new');
  await wait(text('Directory temporarily unavailable.'));
  directoryFailure = false;
  await click(button('Retry temporary employees'));
  await wait(`Boolean(${checkbox('Shared Consultant')}) && Boolean(${checkbox(worker.name)})`);
  assert.equal(await evaluate(`Boolean(${checkbox('Accounts Consultant')}) || Boolean(${checkbox(archived.name)})`), false);
  assert.ok(requests.some(({ role, route, companyId, query }) => role === 'supervisor' && route === '/temporary-employees' &&
    companyId === company.id && query.departmentId === dispatch.id));
  await open();
  assert.equal(await evaluate(`Boolean((${dialog}).querySelector('select'))`), false);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await wait(`!(${dialog}) && document.activeElement === ${openButton}`);
  await open();
  await type(nameInput, 'New Preview Consultant');
  await click(submit);
  await wait(text('Directory rejected that entry. Please retry.'));
  assert.equal(await evaluate(`${nameInput}.value`), 'New Preview Consultant');
  await screenshot('mobile-temporary-creation-error');
  const touchTargets = await evaluate(`[${openButton}, ${submit}].map((node) => node.getBoundingClientRect().height)`);
  assert.ok(touchTargets.every((height) => height >= 44), `Insufficient touch targets: ${touchTargets}`);
  await click(submit);
  await wait(`!(${dialog}) && Boolean(${checkbox('New Preview Consultant')})`);
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await click(checkbox('New Preview Consultant'));
  await click(checkbox(worker.name));
  await type(`document.querySelector('input[placeholder="Enter a task title"]')`, 'Mixed Preview Assignment');
  await evaluate(`${openButton}.scrollIntoView({ block: 'center' })`);
  await screenshot('mobile-mixed-task-assignment');
  await click(button('Assign task'));
  await wait(`location.pathname === '/tasks'`);
  const create = requests.find(({ route, method }) => route === '/tasks' && method === 'POST');
  assert.deepEqual(create.body.assignedEmployeeIds, [worker.id]);
  assert.deepEqual(create.body.temporaryEmployeeIds, [people.find(({ name }) => name === 'New Preview Consultant').id]);
  assert.equal(create.body.departmentId, dispatch.id);

  await viewport(1280, 850);
  const employeeFilter = `document.querySelector('select[aria-label="Employee"]')`;
  const optionValue = (label) => `([...(${employeeFilter})?.options ?? []].find((option) => option.textContent.trim() === ${JSON.stringify(label)})?.value)`;
  const temporaryLabel = managed.name + ' (Temporary)';
  await wait(`Boolean(${optionValue(temporaryLabel)}) && Boolean(${optionValue(worker.name)}) && ${text(task.title)} && ${text(managedTask.title)}`);
  assert.equal(await evaluate(optionValue('All employees')), '');
  assert.equal(await evaluate(`Boolean(${optionValue('Accounts Consultant (Temporary)')})`), false);
  const filterRequests = requests.length;
  await choose(employeeFilter, await evaluate(optionValue(temporaryLabel)));
  await wait(`${text(managedTask.title)} && !${text(task.title)}`);
  assert.ok(requests.slice(filterRequests).some(({ route, method, query }) => route === '/tasks' && method === 'GET' &&
    query.temporaryEmployeeId === managed.id && !('assignee' in query)));
  await screenshot('desktop-temporary-employee-filter');

  await choose(employeeFilter, await evaluate(optionValue(worker.name)));
  await wait(`${text(task.title)} && !${text(managedTask.title)}`);
  assert.ok(requests.slice(filterRequests).some(({ route, method, query }) => route === '/tasks' && method === 'GET' &&
    query.assignee === worker.id && !('temporaryEmployeeId' in query)));

  const clearingRequests = requests.length;
  await choose(employeeFilter, '');
  await wait(`${text(task.title)} && ${text(managedTask.title)}`);
  assert.ok(requests.slice(clearingRequests).some(({ route, method, query }) => route === '/tasks' && method === 'GET' &&
    !('temporaryEmployeeId' in query) && !('assignee' in query)));

  await viewport(375, 812);
  await changeUser('peer');
  await navigate('/tasks/new');
  await wait(`Boolean(${checkbox('New Preview Consultant')})`);
  assert.equal(await evaluate(`Boolean(${checkbox('Accounts Consultant')})`), false);
  await changeUser('multi');
  await navigate('/tasks/new');
  await wait(`Boolean(${supervisorTaskDepartment})`);
  assert.equal(await evaluate(`${supervisorTaskDepartment}.value`), '');
  await open();
  await choose(`(${dialog}).querySelector('select')`, accounts.id);
  await type(nameInput, 'Multi-department Consultant');
  await click(submit);
  await wait(`!(${dialog})`);
  assert.equal(requests.find(({ route, method, role }) => route === '/temporary-employees' && method === 'POST' && role === 'multi').body.departmentId,
    accounts.id);

  await changeUser('admin');
  await viewport(1280, 850);
  await navigate('/tasks');
  await wait(text(archived.name));
  await screenshot('desktop-temporary-task-row');
  await navigate('/tasks/' + task.id + '/edit');
  await wait(text(archived.name));
  await wait(`Boolean(${button('Copy Task Details')})`);
  await click(button('Copy Task Details'));
  await wait(text('Task details copied'));
  const copied = await evaluate('window.previewClipboardText');
  assert.ok(copied.includes(task.title) && copied.includes(task.description) && copied.includes(task.referenceId) && copied.includes(dispatch.name));
  assert.match(copied, /02 Jan(?:uary)? 2031/);
  assert.ok(!copied.includes(archived.name));
  await evaluate('window.rejectPreviewClipboard = true');
  await click(button('Copy Task Details'));
  const fallback = `document.querySelector('textarea[aria-label="Task details to copy"]')`;
  await wait(`Boolean(${fallback})`);
  assert.equal(await evaluate(`${fallback}.value`), copied);
  await click(button('Save changes'));
  await wait(`location.pathname === '/tasks'`);
  const edit = requests.find(({ route, method }) => route === '/tasks/' + task.id && method === 'PATCH');
  assert.deepEqual(edit.body.assignedEmployeeIds, [worker.id]);
  assert.deepEqual(edit.body.temporaryEmployeeIds ?? task.temporaryEmployeeIds, [archived.id]);

  await navigate('/employees/temporary');
  await wait(`Boolean(${labelledButton('View ' + managed.name)})`);
  assert.equal(await evaluate(text('Accounts Consultant')), true);
  await click(labelledButton('View ' + managed.name));
  await wait(text('Courier verified the first delivery.'));
  assert.equal(await evaluate(text('Total tasks')), true);
  await evaluate(`[...document.querySelectorAll('summary')].find((node) => node.textContent.trim() === 'Progress history').click()`);
  await wait(`[...document.querySelectorAll('details[open] li')].some((node) => node.textContent.includes('Courier verified the first delivery.'))`);
  await screenshot('desktop-temporary-employee-history');
  await navigate('/tasks/' + managedTask.id + '/edit');
  await wait(text('Temporary assignment progress'));
  assert.equal(await evaluate(`Boolean(${button('Record progress')})`), false);

  await changeUser('supervisor');
  await viewport(375, 812);
  await navigate('/employees');
  const managementLink = `document.querySelector('a[href="/employees/temporary"]')`;
  await wait(`Boolean(${managementLink})`);
  await click(managementLink);
  await wait(`Boolean(${labelledButton('Archive ' + managed.name)})`);
  assert.equal(await evaluate(text('Accounts Consultant')), false);
  await click(labelledButton('Edit name for ' + managed.name));
  await wait(`Boolean(${dialog})`);
  await type(nameInput, '  Seasonal Courier Updated  ');
  await click(button('Save name', `(${dialog})`));
  await wait(`Boolean(${labelledButton('Archive Seasonal Courier Updated')})`);
  assert.equal(requests.find(({ route, method }) => route === '/temporary-employees/' + managed.id && method === 'PATCH').body.name, 'Seasonal Courier Updated');

  await click(labelledButton('Archive ' + managed.name));
  await wait(text('Task check temporarily unavailable.'));
  const archiveConfirm = button('Archive employee', `(${dialog})`);
  assert.equal(await evaluate(`${archiveConfirm}.disabled`), true);
  assert.equal(requests.some(({ route }) => route === `/temporary-employees/${managed.id}/archive`), false);
  archiveCheckFailure = false;
  await click(button('Retry task check', `(${dialog})`));
  await wait(text('This employee has 1 unfinished task.'));
  assert.ok(await evaluate(`${archiveConfirm}.getBoundingClientRect().height >= 44 && document.documentElement.scrollWidth <= innerWidth`));
  await screenshot('mobile-temporary-archive-warning');
  await click(archiveConfirm);
  await wait(`!(${dialog}) && !${text(managed.name)}`);
  await click(button('Archived'));
  await wait(`Boolean(${labelledButton('Restore ' + managed.name)})`);
  await click(labelledButton('View ' + managed.name));
  await wait(text('Courier verified the first delivery.'));
  await click(button('Back to directory'));
  await wait(`Boolean(${labelledButton('Restore ' + managed.name)})`);
  await click(labelledButton('Restore ' + managed.name));
  await wait(`Boolean(${dialog})`);
  await click(button('Restore employee', `(${dialog})`));
  await wait(`!(${dialog}) && !${text(managed.name)}`);
  await click(button('Active'));
  await wait(`Boolean(${labelledButton('View ' + managed.name)})`);
  assert.ok(requests.some(({ route, method }) => route === `/temporary-employees/${managed.id}/restore` && method === 'PATCH'));

  await navigate('/tasks/' + managedTask.id + '/edit');
  await wait(`Boolean(${button('Record progress')})`);
  await click(button('Record progress'));
  const progressInput = `([...document.querySelectorAll('textarea')].find((element) => element.labels[0]?.textContent.includes('Progress note'))) `;
  await wait(`Boolean(${progressInput})`);
  await type(progressInput, 'The Supervisor checked the final manifest.');
  await click(button('Save progress'));
  await wait(text('The Supervisor checked the final manifest.'));
  const savedProgress = requests.find(({ route, method }) => route === `/tasks/${managedTask.id}/temporary-assignments/${managedAssignmentId}/progress` && method === 'POST');
  assert.equal(savedProgress.role, 'supervisor');
  assert.equal(savedProgress.body.note, 'The Supervisor checked the final manifest.');
  assert.equal(savedProgress.body.action, 'PROGRESS');

  await changeUser('employee');
  await navigate('/tasks');
  await wait(text(task.title));
  assert.equal(await evaluate(`${text(archived.name)} || Boolean(${button('Copy Task Details')}) || Boolean(${openButton})`), false);
  await navigate('/employees/temporary');
  await wait(`location.pathname === '/tasks' && ${text(task.title)}`);
  assert.ok(!requests.some(({ role, route }) => role === 'employee' && route.startsWith('/temporary-employees')));
  assert.ok(!requests.some(({ route }) => route.includes('/whatsapp')));
  assert.ok(!blocked.some((host) => /whatsapp|graph\.facebook/i.test(host)));
  assert.deepEqual(errors, []);
  console.log('PASS: temporary assignment, scoped progress, directory management, archive and restore on desktop and mobile.');
  console.log('Screenshots: ' + profile);
} catch (error) {
  console.error('Browser diagnostics:', diagnostics.slice(-1500));
  throw error;
} finally {
  socket?.close();
  browser.kill();
}
