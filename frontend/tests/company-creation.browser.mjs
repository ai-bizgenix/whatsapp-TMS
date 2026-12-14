import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
const origin = new URL(process.env.TMS_BROWSER_ORIGIN || 'http://localhost:3010').origin;
assert.match(origin, /^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
const profile = await mkdtemp(join(tmpdir(), 'tms-company-audit-'));
const reportPhotoUrl = new URL('/favicon.ico?daily-report-photo=fixture', origin).href;

function reportPdfFixture() {
  const stream = (label, extraContent = '') => {
    const contents = `BT /F1 18 Tf 32 545 Td (${label}) Tj ET${extraContent}`;
    return `<< /Length ${Buffer.byteLength(contents)} >>\nstream\n${contents}\nendstream`;
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R /Annots [8 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('Daily report fixture, page 1', '\nBT /F1 12 Tf 32 515 Td (View photo) Tj ET'),
    stream('Daily report fixture, page 2'),
    `<< /Type /Annot /Subtype /Link /Rect [32 512 94 528] /Border [0 0 0] /A << /S /URI /URI (${reportPhotoUrl}) >> >>`,
  ];
  const offsets = [];
  let pdf = '%PDF-1.4\n';
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(pdf + `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

// Run against the workspace's local development server. Every API call is mocked.
const edge = spawn(
  process.env.TMS_BROWSER_PATH ||
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  [
    '--headless=new',
    '--disable-gpu',
    '--disable-background-networking',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    'about:blank',
  ],
  { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
);
let socket,
  diagnostics = '';
edge.stderr.on('data', (chunk) => {
  diagnostics += chunk;
});
edge.on('error', (error) => {
  diagnostics += error.message;
});
try {
  let tabs;
  for (let i = 0; i < 40 && !tabs && edge.exitCode === null; i++) {
    try {
      const [port] = (
        await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
      ).split('\n');
      tabs = await (
        await fetch('http://127.0.0.1:' + port + '/json/list')
      ).json();
    } catch {
      await sleep(250);
    }
  }
  assert.ok(tabs, diagnostics);
  const mainTab = tabs.find((tab) => tab.type === 'page');
  socket = new WebSocket(mainTab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('close', () => {
    for (const { reject } of pending.values()) reject(new Error(diagnostics));
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const intercept = (method, params) =>
    send(method, params).catch((error) => {
      if (!/Invalid InterceptionId/.test(error.message)) throw error;
    });
  const user = {
    id: 'preview-owner',
    name: 'Preview Owner',
    email: 'preview@example.test',
    roles: ['ADMIN'],
  };
  const reportPdf = reportPdfFixture();
  const reportRequests = [];
  let reportGate;
  let corruptReport = false;
  let suppressReportForRole;
  const companies = [];
  const subcategories = [];
  const sareeShops = [
    { id: 'psa', name: 'Shop 1', code: 'PSA', departments: [] },
    { id: 'pdc', name: 'Shop 2', code: 'PDC', departments: [] },
  ];
  const sareeDepartments = [{ id: 'production', name: 'Production', active: true }];
  let departmentMove;
  const errors = [];
  let rejectCreate = false;
  let rejectDepartmentCopy = false;
  let rejectArchivedOrganization = true;
  let departmentSequence = 0;
  let pendingCreate;
  let pendingRegistration;
  socket.addEventListener('message', async ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const call = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result);
    }
    if (message.method === 'Runtime.exceptionThrown')
      errors.push(message.params.exceptionDetails.text);
    if (message.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = message.params;
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      await intercept(
        url.origin === origin
          ? 'Fetch.continueRequest'
          : 'Fetch.failRequest',
        url.origin === origin
          ? { requestId }
          : { requestId, errorReason: 'BlockedByClient' },
      );
      return;
    }
    let code = 200;
    let payload;
    const value = request.postData ? JSON.parse(request.postData) : {};
    const isPost = request.method === 'POST';
    if (url.pathname === '/api/auth/session') {
      payload = suppressReportForRole ? { ...user, roles: [suppressReportForRole] } : user;
    }
    else if (url.pathname === '/api/companies' && isPost) {
      pendingCreate = value;
      if (rejectCreate) {
        payload = { message: 'Temporary test failure' };
        code = 503;
        rejectCreate = false;
      } else {
        payload = {
          ...value,
          departments: [],
          whatsappPrefix: 'PREVIEW',
          id: 'preview-company-' + (companies.length + 1),
        };
        companies.push(payload);
        code = 201;
      }
    } else if (url.pathname === '/api/companies') payload = companies;
    else if (
      /^\/api\/companies\/[^/]+$/.test(url.pathname) &&
      request.method === 'PATCH'
    ) {
      payload = companies.find(({ id }) => url.pathname.endsWith('/' + id));
      Object.assign(payload, value);
    } else if (url.pathname === '/api/meta')
      payload = {
        roles: ['ADMIN', 'SUPERVISOR', 'EMPLOYEE'],
        taskTypes: ['SIMPLE'],
      };
    else if (/\/subcategories$/.test(url.pathname) && isPost) {
      payload = {
        id: 'subcategory-' + (subcategories.length + 1),
        name: value.name,
        code: null,
        departments: [],
      };
      subcategories.push(payload);
      code = 201;
    } else if (
      /\/subcategories\/(.+)\/departments$/.test(url.pathname) &&
      isPost
    ) {
      const category = subcategories.find(({ id }) =>
        url.pathname.includes('/' + id + '/'),
      );
      if (rejectDepartmentCopy && value.name === 'Packing') {
        rejectDepartmentCopy = false;
        payload = { message: 'Temporary test failure' };
        code = 503;
      } else {
        payload = { id: 'department-' + ++departmentSequence, ...value };
        category.departments.push(payload);
        code = 201;
      }
    } else if (request.method === 'PATCH' && url.pathname === '/api/companies/saree-art/organization/subcategories/psa/departments/production') {
      departmentMove = value;
      payload = sareeDepartments.shift();
      sareeShops[0].departments.push(payload);
    } else if (url.pathname.startsWith('/api/reports/')) {
      reportRequests.push({ pathname: url.pathname, search: url.search, method: request.method,
        headers: new Headers(request.headers) });
      const gate = reportGate;
      reportGate = undefined;
      if (gate) code = await gate.promise;
      if (code === 200 && /^\/api\/reports\/daily-task-report\/(PSA|PDC|AN)$/.test(url.pathname)) {
        const pdf = corruptReport ? Buffer.from('%PDF-1.4\nMissing PDF structure.') : reportPdf;
        await intercept('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [
            { name: 'Content-Type', value: 'application/pdf' },
            { name: 'Content-Disposition', value: 'attachment; filename="fixture.pdf"' },
          ],
          body: pdf.toString('base64'),
        });
        return;
      }
      code = code === 200 ? 404 : code;
      payload = { message: 'Temporary report failure' };
    } else if (url.pathname === '/api/employees' && isPost) {
      const companyId = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'x-company-id')?.[1];
      pendingRegistration = { companyId, value };
      payload = { id: 'registered-member' };
      code = 201;
    } else if (url.pathname === '/api/employees') {
      const scope = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'x-company-id')?.[1];
      const companyName = companies[0]?.name ?? 'Preview Workspace';
      payload = scope === 'remote-company' ? [
        { id: 'remote-employee', name: 'Remote Employee', companyName: 'Second Company', roles: ['EMPLOYEE'], active: true,
          department: '', organizationAssignments: [{ departmentId: 'remote-dept', departmentName: 'Legal', active: true }] },
      ] : [
        { id: 'roster-employee', name: 'Roster Employee', companyName, roles: ['EMPLOYEE'], active: true,
          phone: '+919876540012', whatsappVerified: false,
          department: '', organizationAssignments: [{ departmentId: 'roster-dispatch', departmentName: 'Dispatch', active: true }] },
        { id: 'roster-supervisor', name: 'Roster Supervisor', companyName, roles: ['SUPERVISOR'], active: true,
          phone: '+919876540013', whatsappVerified: true,
          department: 'Old department label', organizationAssignments: [{ departmentId: 'roster-accounts', departmentName: 'Accounts', active: true }] },
        { id: 'legacy-employee', name: 'Legacy Employee', companyName, roles: ['EMPLOYEE'], active: true,
          department: 'Production' },
      ];
    } else if (url.pathname === '/api/tasks/assignees') {
      payload = url.searchParams.get('departmentId') === subcategories[0]?.departments[0]?.id
        ? [{ id: 'dept-assignee', name: 'Department Assignee', roles: ['EMPLOYEE'], active: true }]
        : [];
    } else if (url.pathname === '/api/tasks') payload = [];
    else if (url.pathname === '/api/owners') payload = [];
    else if (url.pathname === '/api/owners/preview-admin') {
      payload = { id: 'preview-admin', name: 'Preview Admin', email: 'admin@example.test', role: 'ADMIN', whatsappNumber: '+919876540014', whatsappVerified: true, active: true, canEdit: true, canChangeCompanies: true, companies: [companies[0]] };
    }
    else if (url.pathname === '/api/companies/archived-company/organization') {
      if (rejectArchivedOrganization) {
        code = 503;
        payload = { message: 'Temporary organization failure' };
      } else {
        payload = {
          subcategories: [{ id: 'archive', name: 'Archive store', departments: [
            { id: 'archive-accounts', name: 'Accounts', active: true },
          ] }],
          allowsSubcategories: true,

          uncategorizedDepartments: [{ id: 'general', name: 'Administration', active: true }],
        };
      }
    } else if (url.pathname === '/api/companies/remote-company/organization') {
      payload = { allowsSubcategories: true, subcategories: [{ id: 'second-site', name: 'Second Site', code: null, departments: [{ id: 'second-dept', name: 'Legal', active: true }] }], uncategorizedDepartments: [] };
    } else if (url.pathname === '/api/companies/real-estate/organization') {
      payload = {
        allowsSubcategories: false,
        subcategories: [],
        uncategorizedDepartments: [{ id: 'legal', name: 'Legal', active: true }],
      };
    } else if (url.pathname === '/api/companies/saree-art/organization') {
      payload = {
        allowsSubcategories: true,
        subcategories: sareeShops,
        uncategorizedDepartments: sareeDepartments,
      };
    } else if (/\/organization$/.test(url.pathname)) {
      payload = {
        allowsSubcategories: true,
        subcategories,
        uncategorizedDepartments: [],
      };
    } else payload = { unread: 0, previews: [] };
    await intercept('Fetch.fulfillRequest', {
      requestId,
      responseCode: request.method === 'OPTIONS' ? 204 : code,
      responseHeaders: [
        { name: 'content-type', value: 'application/json' },
        { name: 'Access-Control-Allow-Origin', value: '*' },
        {
          name: 'Access-Control-Allow-Headers',
          value: 'authorization, content-type, x-company-id',
        },
      ],
      body:
        request.method === 'OPTIONS'
          ? ''
          : Buffer.from(JSON.stringify(payload)).toString('base64'),
    });
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    assert.ok(
      !result.exceptionDetails,
      result.exceptionDetails?.exception?.description,
    );
    return result.result.value;
  };
  async function wait(expression) {
    for (let i = 0; i < 200; i++) {
      if (await evaluate(expression).catch(() => false)) return;
      await sleep(250);
    }
    throw new Error(
      'Timed out waiting for ' +
        expression +
        ' ' +
        (await evaluate('document.body.innerText')).slice(0, 600),
    );
  }
  const viewport = (width, height) =>
    send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width < 600,
    });
  const navigate = (path) =>
    send('Page.navigate', { url: origin + path });
  const click = (selector) =>
    evaluate(
      'document.querySelector(' + JSON.stringify(selector) + ').click()',
    );
  const type = (selector, value) =>
    evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const choose = (label, value) =>
    evaluate(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((node) => node.firstChild?.textContent.trim().replace(/\\s*\\*$/, '') === ${JSON.stringify(label)});
    const select = label.querySelector('select');
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const clickOrganization = (tag, label) =>
    evaluate(
      `Array.from(document.querySelectorAll(${JSON.stringify('#organization ' + tag)})).find((node) => node.textContent.trim() === ${JSON.stringify(label)}).click()`,
    );
  const selectedGroup = (label, name) =>
    'document.querySelector(' + JSON.stringify('#organization select[aria-label="' + label + '"]') + ')?.selectedOptions[0]?.textContent === ' + JSON.stringify(name);
  const screenshot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(profile, name + '.png'), Buffer.from(data, 'base64'));
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source:
      'localStorage.setItem("ems-session-v2", ' +
      JSON.stringify(
        JSON.stringify({ revision: 'preview', token: 'preview-only', user }),
      ) +
      ')',
  });

  async function verifyDailyReports() {
    const labels = ['PSA Report', 'PDC Report', 'AN Report'];
    const actions = `Array.from(document.querySelectorAll('[aria-label="Generate a daily report"] button'))`;
    const clickAction = (label) => evaluate(`(${actions}).find((button) => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
    const previewSelector = 'main [aria-label$=" Report PDF preview"]';
    const viewer = `document.querySelector(${JSON.stringify(previewSelector)})`;
    const pageCanvas = (number) => `${viewer}?.querySelector('.pdfViewer .page[data-page-number="${number}"] canvas')`;
    const photoLink = `${viewer}?.querySelector('.annotationLayer a[href]')`;
    const close = `Array.from(document.querySelectorAll('main button')).find((button) =>
      /^close preview$/i.test(button.getAttribute('aria-label') || button.textContent.trim()))`;
    const download = "document.querySelector('main a[download]')";
    const currentBlob = () => evaluate(`${download}.href`);
    const waitPreview = (code) => wait(`${viewer}?.getAttribute('aria-label') === ${JSON.stringify(`${code} Report PDF preview`)} && Boolean(${pageCanvas(1)})`);
    const holdReport = () => {
      const gate = Promise.withResolvers();
      reportGate = gate;
      return gate;
    };

    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `if (location.origin === ${JSON.stringify(origin)}) {
        const create = URL.createObjectURL.bind(URL);
        const revoke = URL.revokeObjectURL.bind(URL);
        window.reportBlobs = { created: [], revoked: [] };
        URL.createObjectURL = (blob) => {
          const url = create(blob);
          if (blob.type === 'application/pdf') window.reportBlobs.created.push(url);
          return url;
        };
        URL.revokeObjectURL = (url) => {
          if (window.reportBlobs.created.includes(url)) window.reportBlobs.revoked.push(url);
          revoke(url);
        };
      }`,
    });
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
    await viewport(1440, 900);
    await navigate('/daily-reports');
    await wait(`(${actions}).length === 3`);
    assert.deepEqual(await evaluate(`(${actions}).map((button) => button.textContent.trim())`), labels);
    assert.equal(await evaluate(`!!document.querySelector('main input[type=date]')`), false);
    assert.deepEqual(reportRequests, [], 'Opening Daily Reports must not call a report endpoint');
    await screenshot('daily-reports-actions-desktop');

    const first = holdReport();
    try {
      await clickAction('PSA Report');
      await wait(`(${actions}).every((button) => button.disabled)`);
      await wait(`document.body.innerText.includes('Generating PSA Report')`);
      assert.equal(await evaluate(`Boolean(${viewer})`), false);
      await clickAction('PDC Report');
      await clickAction('PSA Report');
    } finally {
      first.resolve(200);
    }
    await waitPreview('PSA');
    assert.equal(reportRequests.length, 1, 'Pending buttons must prevent duplicate requests');
    const firstPdf = await currentBlob();
    assert.equal(await evaluate(`(async () => {
      const response = await fetch(${JSON.stringify(firstPdf)});
      const bytes = new Uint8Array(await response.arrayBuffer());
      return btoa(String.fromCharCode(...bytes));
    })()`), reportPdf.toString('base64'));
    assert.ok(await evaluate(`Array.from(document.querySelectorAll('h2, h3')).some((heading) => heading.textContent.includes('PSA Report'))`));
    assert.ok(!(await readdir(profile)).some((file) => file.endsWith('.pdf')), 'Preview must not start a download');
    await wait(`${photoLink}?.href === ${JSON.stringify(reportPhotoUrl)}`);
    assert.equal(await evaluate(`(${photoLink}).target`), '_blank');
    assert.ok(await evaluate(`(${photoLink}).relList.contains('noopener')`));
    const photoPoint = await evaluate(`(() => {
      const link = ${photoLink};
      const box = link.getBoundingClientRect();
      const x = Math.floor(box.x + box.width / 2);
      const y = Math.floor(box.y + box.height / 2);
      return link.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`);
    assert.ok(photoPoint, 'View photo must be clickable in the first PDF page');
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...photoPoint, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...photoPoint, button: 'left', clickCount: 1 });
    let photoTab;
    for (let attempt = 0; attempt < 80 && !photoTab; attempt++) {
      const { targetInfos } = await send('Target.getTargets');
      photoTab = targetInfos.find(({ type, targetId, url }) =>
        type === 'page' && targetId !== mainTab.id && url === reportPhotoUrl);
      if (!photoTab) await sleep(125);
    }
    assert.ok(photoTab, 'View photo must open the destination in a separate tab');
    assert.equal(await evaluate('location.pathname'), '/daily-reports');
    assert.equal(await currentBlob(), firstPdf);
    assert.ok(await evaluate(`Boolean(${pageCanvas(1)})`), 'The report must remain open in the original tab');
    await send('Target.closeTarget', { targetId: photoTab.targetId });

    await sleep(500);
    await screenshot('daily-reports-preview-desktop');
    const center = await evaluate(`(() => {
      const box = ${viewer}.getBoundingClientRect();
      return { x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2) };
    })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...center, deltaX: 0, deltaY: 800 });
    await wait(`${viewer}.scrollTop > 0 && Boolean(${pageCanvas(2)})`);
    await screenshot('daily-reports-preview-desktop-multipage');

    const name = await evaluate(`${download}.download`);
    assert.match(name, /\.pdf$/);
    await evaluate(`${download}.click()`);
    let downloaded;
    for (let attempt = 0; attempt < 80 && !downloaded; attempt++) {
      try {
        downloaded = await readFile(join(profile, name));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await sleep(150);
      }
    }
    assert.deepEqual(downloaded, reportPdf, 'Explicit download must be byte-identical to the generated PDF');

    await evaluate(`${close}.click()`);
    await wait(`(${actions}).length === 3 && !(${viewer})`);
    await wait(`window.reportBlobs.revoked.includes(${JSON.stringify(firstPdf)})`);
    assert.equal(await evaluate('document.activeElement.textContent.trim()'), 'PSA Report');

    const failed = holdReport();
    failed.resolve(503);
    await clickAction('PDC Report');
    await wait(`Array.from(document.querySelectorAll('main [role=alert]')).some((alert) => /report|temporary/i.test(alert.textContent))`);
    assert.equal(await evaluate(`Boolean(${viewer})`), false);
    assert.ok(await evaluate(`(${actions}).every((button) => !button.disabled)`));
    await clickAction('PDC Report');
    await waitPreview('PDC');
    const retryPdf = await currentBlob();
    assert.notEqual(retryPdf, firstPdf);
    await evaluate(`${close}.click()`);
    await wait(`window.reportBlobs.revoked.includes(${JSON.stringify(retryPdf)})`);

    await viewport(375, 800);
    await wait('document.querySelector("#workspace-navigation")?.getBoundingClientRect().right <= 0');
    await screenshot('daily-reports-actions-mobile');
    await clickAction('AN Report');
    await waitPreview('AN');
    const mobilePdf = await currentBlob();
    assert.ok(await evaluate(`(() => {
      const preview = ${viewer}.getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth && preview.left >= 0 &&
        preview.right <= innerWidth + 1 && preview.width >= innerWidth * 0.8 && preview.height >= 360;
    })()`), 'The PDF preview must fit the mobile page without horizontal overflow');
    await sleep(500);
    await screenshot('daily-reports-preview-mobile');
    await viewport(1440, 900);
    assert.ok(await evaluate(`(() => {
      const preview = ${viewer}.getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth && preview.width >= 850 && preview.height >= 480;
    })()`), 'The PDF preview must use the available desktop area');

    const navigateFromSidebar = async (name) => {
      const button = `Array.from(document.querySelectorAll('#workspace-navigation button')).find((button) =>
        button.textContent.trim() === ${JSON.stringify(name)})`;
      await wait(`Boolean(${button})`);
      await evaluate(`${button}.click()`);
    };
    await navigateFromSidebar('Companies');
    await wait(`location.pathname === '/companies' && window.reportBlobs.revoked.includes(${JSON.stringify(mobilePdf)})`);
    await navigateFromSidebar('Daily Reports');
    await wait(`(${actions}).length === 3`);
    const late = holdReport();
    try {
      await clickAction('PSA Report');
      await wait(`(${actions}).every((button) => button.disabled)`);
      for (let attempt = 0; reportRequests.length < 5 && attempt < 100; attempt++) await sleep(50);
      assert.equal(reportRequests.length, 5, 'The request must be in flight before leaving the page');
      await navigateFromSidebar('Companies');
      await wait("location.pathname === '/companies'");
    } finally {
      late.resolve(200);
    }
    await navigateFromSidebar('Daily Reports');
    await wait(`(${actions}).length === 3`);
    assert.equal(await evaluate(`Boolean(${viewer})`), false, 'A stale response must not reopen the preview');
    assert.deepEqual(await evaluate('window.reportBlobs.created'), await evaluate('window.reportBlobs.revoked'));

    corruptReport = true;
    try {
      await clickAction('AN Report');
      await wait(`Array.from(document.querySelectorAll('main [role=alert]')).some((alert) =>
        alert.textContent.includes('Inline PDF viewing is unavailable')) && ${download}?.href.startsWith('blob:')`);
    } finally {
      corruptReport = false;
    }
    assert.equal(await evaluate(`Boolean(${pageCanvas(1)})`), false);
    const fallbackPdf = await currentBlob();
    await evaluate(`${close}.click()`);
    await wait(`window.reportBlobs.revoked.includes(${JSON.stringify(fallbackPdf)})`);

    await evaluate("Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, value: false })");
    await clickAction('AN Report');
    await wait(`document.body.innerText.includes('Inline PDF viewing is unavailable in this browser') && ${download}?.href.startsWith('blob:')`);
    assert.equal(await evaluate(`Boolean(${viewer})`), false);
    const unsupportedPdf = await currentBlob();
    await evaluate(`${close}.click()`);
    await wait(`window.reportBlobs.revoked.includes(${JSON.stringify(unsupportedPdf)})`);

    for (const [role, path] of [['SUPERVISOR', '/dashboard'], ['EMPLOYEE', '/tasks']]) {
      suppressReportForRole = role;
      await navigate('/daily-reports');
      await wait(`location.pathname === ${JSON.stringify(path)}`);
      assert.equal(await evaluate(`(${actions}).length`), 0);
    }
    suppressReportForRole = undefined;
    assert.deepEqual(reportRequests.map(({ pathname }) => pathname.split('/').pop()), ['PSA', 'PDC', 'PDC', 'AN', 'PSA', 'AN', 'AN']);
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format();
    for (const request of reportRequests) {
      assert.equal(request.method, 'GET');
      assert.equal(request.search, `?date=${date}`);
      assert.equal(request.headers.get('authorization'), 'Bearer preview-only');
      assert.equal(request.headers.get('x-company-id'), null);
    }
    console.log('PASS: Admin-only reports, on-demand code and date, preview photo opens in a new tab, exact download, loading, retry, cleanup, late response, fallback, and mobile/desktop layout.');
  }

  await viewport(375, 667);
  await navigate('/companies/new');
  await wait('!!document.querySelector("#company-name")');
  assert.equal(await evaluate('document.documentElement.scrollWidth'), 375);
  assert.equal(
    await evaluate('!!document.querySelector("#new-department")'),
    false,
  );
  await screenshot('mobile-create');
  await click('button[type=submit]');
  await wait('document.body.innerText.includes("Enter a company name.")');
  assert.equal(await evaluate('document.activeElement.id'), 'company-name');
  await type('#company-name', 'Preview Workspace');
  rejectCreate = true;
  await click('button[type=submit]');
  await wait('document.body.innerText.includes("Temporary test failure")');
  assert.equal(
    await evaluate('document.querySelector("#company-name").value'),
    'Preview Workspace',
  );
  await click('button[type=submit]');
  await wait(
    'location.hash==="#organization" && document.body.innerText.includes("No shops yet")',
  );
  assert.deepEqual(pendingCreate, {
    name: 'Preview Workspace',
    description: '',
    status: 'active',
  });
  await clickOrganization('button', 'Add shop');
  await type('#organization input', 'Field Services');
  await click('#organization form button[type=submit]');
  await wait(
    selectedGroup('Shops', 'Field Services'),
  );
  await clickOrganization('button', 'Add department');
  await type('#organization form input', 'Dispatch');
  await clickOrganization('button', 'Save department');
  await wait('document.body.innerText.includes("Departments (1)")');
  assert.equal(await evaluate('document.documentElement.scrollWidth'), 375);
  await screenshot('mobile-organization');
  await clickOrganization('button', 'Add department');
  await type('#organization form input', 'Packing');
  await clickOrganization('button', 'Save department');
  await wait(
    'document.querySelector("#organization").innerText.includes("Departments (2)")',
  );
  await clickOrganization('button', 'Company-level departments');
  await wait('document.querySelector("#organization").innerText.includes("Teams that serve the whole company.")');
  assert.ok(await evaluate(`!document.querySelector('#organization [aria-label="Department list"]')`));
  assert.ok(await evaluate(`Array.from(document.querySelectorAll('[aria-label="Organization sections"] button'), (button) => button.textContent.trim()).join(',') === 'Shops,Company-level departments'`));
  await clickOrganization('button', 'Shops');
  await clickOrganization('button', 'Add shop');
  await type('#organization form input', 'Site support');
  await clickOrganization('button', 'Save shop');
  await wait(
    selectedGroup('Shops', 'Site support'),
  );
  await clickOrganization('button', 'Copy departments');
  await choose('Copy from', subcategories[0].id);
  assert.ok(await evaluate(`!document.querySelector('#organization dialog').innerText.includes('Department location')`));
  await wait(
    'document.querySelector("#organization").innerText.includes("Copy 2 departments")',
  );
  assert.ok(
    await evaluate(
      'document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth',
    ),
  );
  await screenshot('mobile-copy-departments');
  rejectDepartmentCopy = true;
  await clickOrganization('button', 'Copy 2 departments');
  await wait(
    'document.querySelector("#organization").innerText.includes("1 copied") && document.querySelector("#organization").innerText.includes("copy Packing")',
  );
  assert.ok(
    await evaluate('document.documentElement.scrollHeight <= innerHeight'),
  );
  await viewport(667, 375);
  const copyHeight = await evaluate('document.documentElement.scrollHeight');
  assert.ok(
    copyHeight <= 375,
    `Copy retry should fit in a short landscape viewport (${copyHeight}px)`,
  );
  await viewport(375, 667);
  assert.deepEqual(
    subcategories[1].departments.map(({ name }) => name),
    ['Dispatch'],
  );
  await clickOrganization('button', 'Copy 1 department');
  await wait(
    'document.querySelector("#organization").innerText.includes("Name already in use here") && document.querySelector("#organization").innerText.includes("1 copied") && !document.querySelector("#organization").innerText.includes("copy Packing")',
  );
  assert.deepEqual(
    subcategories[1].departments.map(({ name }) => name),
    ['Dispatch', 'Packing'],
  );
  const assertEditFits = async (width) => {
    const viewportSize = await evaluate(
      '({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, available: innerHeight })',
    );
    assert.ok(
      viewportSize.height <= viewportSize.available,
      `Edit Company overflows at ${width} × ${viewportSize.available} (${viewportSize.height}px)`,
    );
    assert.equal(viewportSize.width, width);
  };
  const chooseEditSection = (label) =>
    evaluate(
      `Array.from(document.querySelectorAll('[aria-label="Edit Company sections"] button')).find((node) => node.textContent.trim() === ${JSON.stringify(label)}).click()`,
    );
  await click('#organization dialog button[aria-label="Close copy departments"]');
  await wait('!document.querySelector("dialog[open]")');
  await assertEditFits(375);
  await chooseEditSection('Company details');
  await assertEditFits(375);
  await screenshot('mobile-edit');
  await viewport(320, 568);
  await assertEditFits(320);
  await type('#company-name', 'Unsaved name');
  await chooseEditSection('Structure');
  await assertEditFits(320);
  assert.ok(
    await evaluate('!!document.querySelector("#organization").offsetParent'),
  );
  await screenshot('narrow-organization');
  await chooseEditSection('Company details');
  assert.equal(
    await evaluate('document.querySelector("#company-name").value'),
    'Unsaved name',
  );
  await type('#company-name', '');
  await click('main form button[type=submit]');
  await wait('document.body.innerText.includes("Enter a company name.")');
  await assertEditFits(320);
  await viewport(667, 375);
  await assertEditFits(667);
  await type('#company-name', 'Preview Workspace');
  await click('#organization button[aria-label="Edit Dispatch"]');
  await wait('!!document.querySelector("#organization form input")');
  await assertEditFits(667);
  await clickOrganization('button', 'Cancel');
  await clickOrganization('button', 'Shops');
  await screenshot('landscape-edit');
  await viewport(1280, 720);
  await assertEditFits(1280);
  assert.ok(
    await evaluate(
      '!!document.querySelector("#company-name").offsetParent && !!document.querySelector("#organization").offsetParent',
    ),
  );
  await screenshot('desktop-edit');
  await click('main form button[type=submit]');
  await wait('document.body.innerText.includes("Company updated.")');
  assert.ok(
    await evaluate(
      'location.pathname.endsWith("/edit") && !!document.querySelector("#organization").offsetParent',
    ),
  );
  await navigate('/companies/new');
  await wait('!!document.querySelector("#company-name")');
  assert.ok(
    await evaluate('document.documentElement.scrollHeight <= innerHeight'),
  );
  await screenshot('desktop-create');
  companies.push({
    id: 'archived-company',
    name: 'Archived Company',
    description: 'Inactive workspace',
    status: 'inactive',
    departments: ['Accounts', 'Administration'],
  });
  await navigate('/companies');
  const companyCard = (id) => 'article[aria-labelledby="company-' + id + '"]';
  const activeCard = companyCard(companies[0].id);
  const archivedCard = companyCard('archived-company');
  await wait(`document.querySelector(${JSON.stringify(archivedCard)})?.innerText.includes("Temporary organization failure")`);
  rejectArchivedOrganization = false;
  await click(archivedCard + ' button');
  await wait(`!!document.querySelector(${JSON.stringify(archivedCard + ' [aria-label="Departments in Archive store"]')})`);
  assert.ok(await evaluate(`document.querySelector(${JSON.stringify(archivedCard)}).innerText.includes("Administration")`));
  for (const width of [320, 440, 1440]) {
    await viewport(width, 900);
    if (width < 600)
      await wait('document.querySelector("#workspace-navigation")?.getBoundingClientRect().right <= 0');
    const serviceGroup = activeCard + ' [aria-label="Departments in Field Services"]';
    const siteGroup = activeCard + ' [aria-label="Departments in Site support"]';
    await wait(`!!document.querySelector(${JSON.stringify(serviceGroup)}) && !!document.querySelector(${JSON.stringify(siteGroup)})`);
    assert.match(await evaluate(`document.querySelector(${JSON.stringify(serviceGroup)}).innerText`), /Dispatch/);
    assert.match(await evaluate(`document.querySelector(${JSON.stringify(siteGroup)}).innerText`), /Dispatch/);
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await screenshot(`company-hierarchy-${width}`);
  }
  await wait(
    'Array.from(document.querySelectorAll("button")).some(b => b.title === "Add Company" || b.textContent.trim() === "Add Company")',
  );
  await evaluate(
    'Array.from(document.querySelectorAll("button")).find(b => b.title === "Add Company" || b.textContent.trim() === "Add Company").click()',
  );
  await wait('!!document.querySelector("dialog[open] #company-name")');
  await screenshot('desktop-dialog');
  await verifyDailyReports();
  companies.push({ id: 'remote-company', name: 'Second Company', status: 'active', departments: [] });
  const firstCompany = companies[0].id;
  const [fieldServices, siteSupport] = subcategories;
  const [dispatch, packing] = fieldServices.departments;
  const [siteDispatch] = siteSupport.departments;
  const departmentOptions = () => evaluate('Array.from(document.querySelectorAll("fieldset select")[2].options, option => option.value).filter(Boolean)');
  const assertEmptyCompany = async () => {
    await wait('document.querySelectorAll("fieldset select").length === 2');
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("fieldset select"), select => [select.value, select.disabled])'), [['', false], ['', true]]);
  };
  const chooseGroup = (value) => choose('Department group', value);
  const waitForDepartmentGroup = () => wait('document.querySelectorAll("fieldset select").length === 3 && !document.querySelectorAll("fieldset select")[1].disabled');
  await viewport(360, 720);
  await navigate('/employees/new?company=' + firstCompany);
  await assertEmptyCompany();
  await choose('Company', firstCompany);
  await waitForDepartmentGroup();
  assert.equal(await evaluate('document.querySelectorAll("fieldset select")[2].disabled'), true);
  await chooseGroup(fieldServices.id);
  assert.deepEqual(await departmentOptions(), [dispatch.id, packing.id]);
  await choose('Department', dispatch.id);
  const addAssignment = () =>
    evaluate(
      `Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === 'Add another assignment').click()`,
    );
  await addAssignment();
  await chooseGroup(siteSupport.id);
  await choose('Department', siteDispatch.id);
  assert.equal(await evaluate('document.querySelectorAll("fieldset select")[2].value'), siteDispatch.id);
  for (const width of [360, 390, 768, 1024, 1440]) {
    await viewport(width, 800);
    assert.ok(
      await evaluate('document.documentElement.scrollWidth <= innerWidth'),
      `Registration overflows at ${width}px`,
    );
    if (width === 360 || width === 1440)
      await screenshot(`registration-${width}`);
  }
  await wait('!!document.querySelector("ul[aria-label=\\"Selected assignments\\"] li")');
  await choose('Company', 'remote-company');
  await waitForDepartmentGroup();
  assert.ok(await evaluate(`!document.querySelector('[aria-label="Selected assignments"]')`));
  assert.equal(await evaluate('document.querySelectorAll("fieldset select")[2].disabled'), true);
  await chooseGroup('second-site');
  assert.deepEqual(await departmentOptions(), ['second-dept']);
  await choose('Department', 'second-dept');
  await type('input[placeholder="Employee name"]', 'Preview Employee');
  await click('button[title="Create Employee"]');
  await wait('location.pathname === "/employees"');
  assert.equal(pendingRegistration.companyId, 'remote-company');
  assert.deepEqual(pendingRegistration.value.organizationDepartmentIds, ['second-dept']);

  await navigate('/employees/new?role=supervisor&company=' + firstCompany);
  await assertEmptyCompany();
  await choose('Company', firstCompany);
  await waitForDepartmentGroup();
  await chooseGroup(siteSupport.id);
  assert.deepEqual(await departmentOptions(), siteSupport.departments.map(({ id }) => id));
  await choose('Department', siteDispatch.id);
  await type('input[placeholder="Supervisor name"]', 'Preview Supervisor');
  await type('input[type="email"]', 'supervisor@example.test');
  await type('#employee-login-password', 'safe-demo-password');
  await screenshot('registration-supervisor');
  await click('button[title="Create Supervisor"]');
  await wait('location.pathname === "/employees"');
  assert.equal(pendingRegistration.companyId, firstCompany);
  assert.deepEqual(pendingRegistration.value.roles, ['SUPERVISOR']);
  assert.deepEqual(pendingRegistration.value.organizationDepartmentIds, [siteDispatch.id]);
  assert.deepEqual(pendingRegistration.value.supervisorOrganizationDepartmentIds, [siteDispatch.id]);
  const chooseCompany = (value) => evaluate(`(() => {
    const select = document.querySelector('select[aria-label="Company"]');
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  for (const width of [320, 440, 1440]) {
    await viewport(width, 800);
    await navigate('/employees');
    await wait('document.body.innerText.includes("Roster Supervisor")');
    await chooseCompany('all');
    await wait('location.search.includes("company=all") && document.body.innerText.includes("Remote Employee") && document.body.innerText.includes("Roster Supervisor")');
    const rowText = (name) => evaluate(
      `Array.from(document.querySelectorAll('main h2')).find(node => node.textContent === ${JSON.stringify(name)}).closest('li').innerText`,
    );
    assert.match(await rowText('Roster Employee'), /Dispatch/);
    assert.match(await rowText('Roster Supervisor'), /Accounts/);
    assert.match(await rowText('Roster Employee'), /\bUnverified\b/);
    assert.match(await rowText('Roster Supervisor'), /\bVerified\b/);
    assert.doesNotMatch(await rowText('Legacy Employee'), /\b(?:Verified|Unverified)\b/);
    assert.doesNotMatch(await rowText('Roster Supervisor'), /Old department label/);
    assert.match(await rowText('Legacy Employee'), /Production/);
    assert.match(await rowText('Remote Employee'), /Legal/);
    const layout = await evaluate(`(() => {
      const name = Array.from(document.querySelectorAll('main h2')).find(node => node.textContent === 'Roster Supervisor');
      const row = name.closest('li');
      const labels = Array.from(row.querySelectorAll('.sr-only'));
      const secretLabel = (text) => labels.find(label => label.textContent.trim() === text);
      const departments = secretLabel('Departments').closest('p');
      const company = secretLabel('Company').parentElement;
      const status = Array.from(row.querySelectorAll('span')).find(node => node.textContent === 'Active');
      const view = row.querySelector('a[title="View"]');
      const edit = row.querySelector('a[title="Edit"]');
      const midpoint = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
      const head = Array.from(document.querySelectorAll('[aria-hidden=true] span')).find(el => el.textContent === 'Departments' && el.offsetWidth > 0);
      return {
        statusAndDepartmentShareLine: Math.abs(midpoint(status) - midpoint(departments)) < 2,
        departmentFollowsStatus: departments.getBoundingClientRect().top >= status.getBoundingClientRect().bottom - 2,
        companyFollowsDepartment: company.getBoundingClientRect().top >= departments.getBoundingClientRect().top - 2,
        departmentFits: departments.getBoundingClientRect().right <= row.getBoundingClientRect().right,
        compactActions: [view, edit].every(link => getComputedStyle(link).borderTopWidth === '0px' && link.offsetWidth < 44) && midpoint(view) === midpoint(edit),
        nameAlign: getComputedStyle(name).textAlign,
        nameCellAlign: getComputedStyle(name.parentElement.parentElement).justifySelf,
        namesShareStart: Array.from(row.parentElement.querySelectorAll('h2')).every(
          heading => Math.abs(heading.getBoundingClientRect().left - name.getBoundingClientRect().left) < 1
        ),
        departmentAlign: getComputedStyle(departments).justifyContent,
        headersCentered: !!head && Array.from(head.parentElement.children).every(el => getComputedStyle(el).textAlign === 'center'),
      };
    })()`);
    await screenshot(`team-departments-${width}`);
    if (width === 1440) {
      assert.equal(layout.nameAlign, 'start');
      assert.equal(layout.nameCellAlign, 'center');
      assert.ok(layout.namesShareStart);
      assert.equal(layout.departmentAlign, 'center');
      assert.ok(layout.headersCentered);
    } else {
      assert.ok(layout.compactActions);
      assert.ok(layout.statusAndDepartmentShareLine || layout.departmentFollowsStatus,
        `Department must sit beside or below its status at ${width}px`);
      assert.ok(layout.companyFollowsDepartment && layout.departmentFits,
        `Qualified department and company must fit in the card at ${width}px`);
    }
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  }
  await click('a[aria-label="View Remote Employee"]');
  await wait('location.pathname === "/employees/remote-employee" && document.body.innerText.includes("Legal")');
  await click('a[title="Back to Employees"]');
  await wait('location.search.includes("company=all") && document.body.innerText.includes("Remote Employee")');
  await click('a[aria-label="Edit Remote Employee"]');
  await wait('location.pathname === "/employees/remote-employee/edit" && Array.from(document.querySelectorAll("input")).some(input => input.value === "Remote Employee")');
  await navigate('/employees?company=all');
  await wait('document.body.innerText.includes("Remote Employee")');
  await chooseCompany('remote-company');
  await wait('location.search.includes("company=remote-company") && document.body.innerText.includes("Remote Employee") && !document.body.innerText.includes("Roster Supervisor")');
  for (const [path, role, verification] of [
    ['/employees/roster-employee?company=' + firstCompany, 'Employee', 'Unverified'],
    ['/employees/roster-supervisor?company=' + firstCompany, 'Supervisor', 'Verified'],
    ['/owners/preview-admin', 'Admin', 'Verified'],
    ['/employees/remote-employee?company=remote-company', 'Employee', 'No number'],
  ]) {
    await viewport(360, 800);
    await navigate(path);
    await wait(`Array.from(document.querySelectorAll('main p, main dd')).some(node => node.textContent.trim() === ${JSON.stringify(verification)})`);
    for (const width of [360, 1440]) {
      await viewport(width, 800);
      assert.ok(await evaluate(`(() => {
        const back = document.querySelector('a[title="Back to Team"], a[title="Back to Employees"]');
        const header = back.closest('header');
        const role = Array.from(header.querySelectorAll('h2 span')).find(node => node.textContent === ${JSON.stringify(role)});
        return role?.classList.contains('rounded-full') && Math.abs(back.getBoundingClientRect().right - header.getBoundingClientRect().right) < 2 && document.documentElement.scrollWidth <= innerWidth;
      })()`));
      if (verification !== 'No number') await screenshot(`profile-${role.toLowerCase()}-${width}`);
    }
  }
  await viewport(390, 800);
  await navigate('/tasks/new');
  await wait('Array.from(document.querySelectorAll("select option")).some(option => option.textContent.includes("Field Services") && option.textContent.includes("Dispatch"))');
  await choose('Task department', dispatch.id);
  await wait('document.body.innerText.includes("Department Assignee")');
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await screenshot('task-department-390');

  companies.unshift(
    { id: 'real-estate', name: 'Paras Real Estate', status: 'active', whatsappPrefix: 'AN', departments: [] },
    { id: 'saree-art', name: 'Paras Saree Art', status: 'active', departments: [] },
  );
  await navigate('/companies');
  await wait('document.body.innerText.includes("Shop 1 (PSA)") && document.body.innerText.includes("Shop 2 (PDC)")');
  await navigate('/companies/saree-art/edit#organization');
  await wait('!!document.querySelector("#organization [aria-label=\x27Organization sections\x27]")');
  await clickOrganization('button', 'Company-level departments');
  await wait('!!document.querySelector(\'#organization button[aria-label="Edit Production"]\')');
  await click('#organization button[aria-label="Edit Production"]');
  await clickOrganization('button', 'Move to shop');
  await wait('document.querySelector("#organization dialog[open]")?.innerText.includes("Existing tasks keep their separately stored shop attribution.")');
  await choose('Shop', 'psa');
  await clickOrganization('button', 'Move department');
  await wait('!document.querySelector("#organization dialog[open]")');
  assert.deepEqual(departmentMove, {});
  await navigate('/companies/real-estate/edit#organization');
  await wait('document.querySelector("#organization")?.innerText.includes("Legal")');
  assert.ok(await evaluate(`!document.querySelector('#organization [aria-label="Organization sections"]') &&
    !document.querySelector('#organization').innerText.includes('Add shop') &&
    document.querySelector('#organization').innerText.includes('Company-level departments')`));
  await click('#organization button[aria-label="Edit Legal"]');
  await wait('document.querySelector("#organization dialog[open]")?.innerText.includes("Edit department")');
  assert.ok(await evaluate('!document.querySelector("#organization dialog").innerText.includes("Move to shop")'));
  await navigate('/employees/new');
  await wait('!!document.querySelector(\'fieldset select option[value="real-estate"]\')');
  await choose('Company', 'real-estate');
  await wait('!!document.querySelector(\'fieldset select option[value="legal"]\')');
  assert.equal(await evaluate('document.querySelectorAll("fieldset select").length'), 2);
  await choose('Department', 'legal');
  await navigate('/tasks/new');
  await wait('document.querySelector(\'select option[value="legal"]\')?.textContent === "Legal"');
  assert.deepEqual(errors, []);
  console.log(
    'PASS: mobile and desktop company creation, validation and retry, subcategory and department setup, list dialog, and report PDF download.',
  );
} finally {
  socket?.close();
  edge.kill();
  console.log('Screenshots: ' + profile);
}
